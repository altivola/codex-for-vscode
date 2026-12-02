const vscode = require('vscode')
const { title } = require('./session')

function pickHistory(load, cached, initialArchived, selectForDeletion = false) {
  let archived = initialArchived
  /** @type {vscode.QuickPick<any>} */
  const picker = vscode.window.createQuickPick()
  const toggleArchive = {
    iconPath: new vscode.ThemeIcon('archive'),
    tooltip: 'Switch between current and archived chats',
  }
  const selectButton = { iconPath: new vscode.ThemeIcon('checklist'), tooltip: 'Select chats to delete' }
  const pageButton = { iconPath: new vscode.ThemeIcon('ellipsis'), tooltip: 'Load more chats' }
  const retryButton = { iconPath: new vscode.ThemeIcon('refresh'), tooltip: 'Retry search' }
  let multi = selectForDeletion
  const checked = new Map()
  let replacing = false
  picker.canSelectMany = multi
  picker.matchOnDescription = true
  const more = { label: '$(ellipsis) Load more chats', alwaysShow: true }
  const retry = { label: '$(refresh) Retry search', alwaysShow: true }
  let generation = 0
  let cursor
  let entries = new Map()
  let timer

  function render(extra) {
    replacing = true
    picker.buttons = multi
      ? [toggleArchive, ...(extra === more ? [pageButton] : extra === retry ? [retryButton] : [])]
      : [toggleArchive, selectButton]
    picker.items = [...entries.values(), ...(!multi && extra ? [extra] : [])]
    if (multi) picker.selectedItems = [...entries.values()].filter((item) => checked.has(item.id))
    replacing = false
  }

  async function page(version, after) {
    picker.busy = true
    try {
      const query = picker.value.trim()
      const response = await load(query, after, archived)
      if (version !== generation) return
      for (const result of response.data) add(result.thread ?? result, result.snippet)
      cursor = response.nextCursor
      render(cursor ? more : undefined)
      picker.placeholder = entries.size ? 'Search chat titles and messages' : 'No chats found. Try a different search.'
    } catch {
      if (version !== generation) return
      render(retry)
      picker.placeholder = 'History could not load. Retry or change the search.'
    } finally {
      if (version === generation) picker.busy = false
    }
  }

  function add(thread, snippet) {
    entries.set(thread.id, {
      label: title(thread),
      description: thread.cwd,
      id: thread.id,
      alwaysShow: true,
      detail:
        snippet?.replace(/\s+/g, ' ').trim() ||
        (thread.updatedAt ? new Date(thread.updatedAt * 1000).toLocaleString() : undefined),
    })
  }

  function search(delay = 0) {
    picker.title = multi
      ? archived
        ? 'Select archived chats to delete'
        : 'Select chats to delete'
      : archived
        ? 'Restore an archived Codex chat'
        : 'Find a Codex chat'
    picker.placeholder = 'Search chat titles and messages'
    clearTimeout(timer)
    const version = ++generation
    const query = picker.value.trim().toLowerCase()
    entries = new Map()
    cursor = undefined
    if (query && !archived) {
      for (const thread of cached()) {
        if (title(thread).toLowerCase().includes(query)) add(thread)
      }
    }
    render()
    picker.busy = true
    timer = setTimeout(() => void page(version), delay)
  }

  return new Promise((resolve) => {
    let result
    picker.onDidChangeValue(() => search(225))
    picker.onDidChangeSelection((items) => {
      if (!multi || replacing) return
      for (const id of entries.keys()) checked.delete(id)
      for (const item of items) if (item.id) checked.set(item.id, item)
      picker.title = `${archived ? 'Select archived chats to delete' : 'Select chats to delete'}${checked.size ? ` · ${checked.size} selected` : ''}`
    })
    picker.onDidTriggerButton((button) => {
      if (button === toggleArchive) {
        archived = !archived
        search()
      } else if (button === selectButton) {
        multi = true
        picker.canSelectMany = true
        search()
      } else if ((button === pageButton || button === retryButton) && !picker.busy) {
        void page(++generation, cursor)
      }
    })
    picker.onDidAccept(() => {
      if (multi) {
        if (!checked.size) return
        result = { deleteItems: [...checked.values()] }
        picker.hide()
        return
      }
      const [item] = picker.selectedItems
      if (!item) return
      if (item === more || item === retry) {
        if (!picker.busy) void page(++generation, cursor)
        return
      }
      result = { id: item.id, archived }
      picker.hide()
    })
    picker.onDidHide(() => {
      ++generation
      clearTimeout(timer)
      picker.dispose()
      resolve(result)
    })
    picker.show()
    search()
  })
}

async function searchSavedMessages(request, threadId, searchTerm, cursor, token) {
  const query = searchTerm.toLowerCase()
  do {
    const page = await request('thread/turns/list', { threadId, cursor, limit: 25, itemsView: 'full' })
    if (token.isCancellationRequested) return undefined
    const data = []
    for (const turn of page.data) {
      for (const item of turn.items ?? []) {
        const text =
          item.type === 'userMessage'
            ? (item.content ?? [])
                .filter((part) => part.type === 'text')
                .map((part) => part.text)
                .join('\n')
            : item.type === 'agentMessage'
              ? item.text
              : item.type === 'exitedReviewMode'
                ? item.review
                : undefined
        const start = text?.toLowerCase().indexOf(query) ?? -1
        if (start < 0) continue
        const end = start + query.length
        const snippet =
          (start > 40 ? '…' : '') + text.slice(Math.max(0, start - 40), end + 70) + (text.length > end + 70 ? '…' : '')
        data.push({ turnId: turn.id, itemId: item.id, snippet })
      }
    }
    if (data.length || !page.nextCursor || page.nextCursor === cursor) return { data, nextCursor: page.nextCursor }
    cursor = page.nextCursor
  } while (!token.isCancellationRequested)
  return undefined
}

async function pickOccurrence(request, threadId) {
  const searchTerm = (
    await vscode.window.showInputBox({
      title: 'Find in this chat',
      placeHolder: 'Search all saved messages in this chat',
    })
  )?.trim()
  if (!searchTerm) return undefined
  let cursor
  let native = true
  for (;;) {
    const page = await vscode.window.withProgress(
      {
        location: vscode.ProgressLocation.Notification,
        title: 'Searching saved messages',
        cancellable: true,
      },
      async (_, token) => {
        if (native) {
          try {
            return await request('thread/searchOccurrences', { searchTerm, threadId, cursor, limit: 30 })
          } catch (error) {
            if (!/unknown variant|unknown method|method not found|not supported|unsupported/i.test(error.message))
              throw error
            native = false
          }
        }
        return searchSavedMessages(request, threadId, searchTerm, cursor, token)
      },
    )
    if (!page) return undefined
    const { data, nextCursor } = page
    const choices = data.map((occurrence) => ({ label: occurrence.snippet.replace(/\s+/g, ' ').trim(), occurrence }))
    if (nextCursor) choices.push({ label: '$(ellipsis) More matches' })
    if (cursor) choices.unshift({ label: '$(arrow-left) Start from first result', first: true })
    if (!choices.length) {
      void vscode.window.showInformationMessage('No matching messages in this chat.')
      return undefined
    }
    const picked = await vscode.window.showQuickPick(choices, { title: 'Find in this chat' })
    if (!picked || picked.occurrence) return picked?.occurrence
    cursor = picked.first ? undefined : nextCursor
  }
}

module.exports = { pickHistory, pickOccurrence }
