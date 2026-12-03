const path = require('node:path')
const vscode = require('vscode')
const { title } = require('./session')
const { chatStatus, statusLabels } = require('./activity')

const stateIcons = {
  idle: ['circle-outline', 'descriptionForeground'],
  working: ['sync', 'charts.blue'],
  waiting: ['bell', 'charts.yellow'],
  completed: ['check', 'charts.green'],
  interrupted: ['debug-pause', 'charts.orange'],
  failed: ['error', 'errorForeground'],
}

const filterOptions = [
  ['active', 'Active chats'],
  ['waiting', 'Needs input'],
  ['running', 'Working'],
  ['finished', 'Completed'],
  ['interrupted', 'Stopped'],
  ['failed', 'Failed'],
  ['unread', 'Unread'],
  ['open', 'Open in VS Code'],
  ['closed', 'Closed in VS Code'],
]

async function pickSessionFilters(filters) {
  const picked = await vscode.window.showQuickPick(
    filterOptions.map(([id, label]) => ({
      id,
      label,
      picked: filters.includes(id),
    })),
    { title: 'Filter sessions', canPickMany: true },
  )
  return picked?.map((item) => item.id)
}

function classify(thread, session, outcome, unread, open, lastId) {
  const status = chatStatus(
    thread.status,
    session?.latestTurn?.status ?? outcome,
    session?.approvals.size,
    session?.activeTurn,
  )
  const waiting = status === 'waiting'
  const running = status === 'working'
  return {
    status,
    waiting,
    running,
    finished: status === 'completed',
    interrupted: status === 'interrupted',
    failed: status === 'failed',
    unread,
    open,
    closed: !open,
    active: waiting || running || unread || thread.id === lastId,
  }
}

function matchesFilters(state, filters) {
  if (!filters.length || (filters.includes('active') && state.active)) return true
  const statuses = filters.filter((filter) => filter !== 'active' && filter !== 'open' && filter !== 'closed')
  const locations = filters.filter((filter) => filter === 'open' || filter === 'closed')
  return (
    Boolean(statuses.length || locations.length) &&
    (!statuses.length || statuses.some((filter) => state[filter])) &&
    (!locations.length || locations.some((filter) => state[filter]))
  )
}

function sessionItems(
  { threads, sessions, groups, filters, unread, outcomes, sidebarId, lastId, cursor, root },
  parent,
) {
  const chats = new Map()
  const shown = new Map(groups.map((group) => [group.id, group]))
  for (const thread of threads) {
    const session = sessions.get(thread.id)
    const current = session?.thread ?? thread
    const state = classify(
      current,
      session,
      outcomes.get(thread.id),
      unread.has(thread.id),
      Boolean(session?.panel || sidebarId === thread.id),
      lastId,
    )
    if (!matchesFilters(state, filters)) continue
    const sectionId = thread.section?.id ?? null
    if (sectionId && !shown.has(sectionId)) shown.set(sectionId, thread.section)
    const item = new vscode.TreeItem(title(current))
    item.id = thread.id
    item.contextValue = 'codexSession'
    const statusLabel = statusLabels[state.status]
    const [icon, color] = stateIcons[state.status]
    item.description = `${statusLabel} · ${state.unread ? 'Unread' : path.basename(current.cwd)}`
    item.tooltip = `${title(current)}\n${statusLabel}${state.unread ? ' · Unread' : ''}\n${current.cwd}`
    item.iconPath = new vscode.ThemeIcon(icon, new vscode.ThemeColor(color))
    item.command = { command: `${root}.open`, title: 'Open session', arguments: [thread.id] }
    if (!chats.has(sectionId)) chats.set(sectionId, [])
    chats.get(sectionId).push(item)
  }
  if (parent?.group) return chats.get(parent.group.id) ?? []
  const items = [...shown.values()]
    .filter((group) => !filters.length || chats.has(group.id))
    .map((group) => {
      /** @type {vscode.TreeItem & { group?: any }} */
      const item = new vscode.TreeItem(group.name, vscode.TreeItemCollapsibleState.Expanded)
      item.id = `group-${group.id}`
      item.group = group
      item.contextValue = group.name === 'Pinned' ? 'codexPinnedGroup' : 'codexGroup'
      item.iconPath = new vscode.ThemeIcon('folder')
      return item
    })
  items.push(...(chats.get(null) ?? []))
  if (cursor) items.push({ label: 'Load more sessions', command: { command: `${root}.more`, title: 'Load More' } })
  if (!filters.length)
    items.push({
      label: 'Archived chats',
      iconPath: new vscode.ThemeIcon('archive'),
      command: { command: `${root}.archived`, title: 'Browse archived chats' },
    })
  return items
}

module.exports = { pickSessionFilters, sessionItems }
