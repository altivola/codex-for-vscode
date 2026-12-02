const vscode = require('vscode')

async function listGroups(request) {
  const groups = []
  let cursor
  do {
    const page = await request('threadSection/list', { cursor, limit: 100 })
    groups.push(...page.data)
    cursor = page.nextCursor
  } while (cursor)
  return groups
}

async function manageGroups(request, action, item, selection = []) {
  if (action === 'move') {
    const ids = [
      ...new Set(
        (selection.length ? selection : [item])
          .filter((entry) => entry?.contextValue === 'codexSession')
          .map((entry) => entry.id),
      ),
    ]
    if (!ids.length) return false
    const groups = await listGroups(request)
    const create = { label: 'Create a group', create: true }
    const ungroup = { label: 'Remove from group', id: null }
    const picked = await vscode.window.showQuickPick(
      [create, ...groups.map((group) => ({ label: group.name, id: group.id })), ungroup],
      {
        title: ids.length === 1 ? 'Move chat to a group' : `Move ${ids.length} chats to a group`,
      },
    )
    if (!picked) return false
    let sectionId = picked.id
    if (picked.create) {
      const name = (await vscode.window.showInputBox({ title: 'New session group', prompt: 'Group name' }))?.trim()
      if (!name) return false
      const { section } = await request('threadSection/create', { name })
      sectionId = section.id
    }
    for (const threadId of ids) await request('thread/section/move', { threadId, sectionId })
    return true
  }
  if (action === 'rename') {
    const name = (await vscode.window.showInputBox({ title: 'Rename session group', value: item.group.name }))?.trim()
    if (!name || name === item.group.name) return false
    await request('threadSection/update', { sectionId: item.group.id, name })
    return true
  }
  const confirm = await vscode.window.showInformationMessage(
    `Remove the group "${item.group.name}"? Its chats will return to the ungrouped list.`,
    { modal: true },
    'Remove Group',
  )
  if (confirm !== 'Remove Group') return false
  await request('threadSection/delete', { sectionId: item.group.id })
  return true
}

module.exports = { listGroups, manageGroups }
