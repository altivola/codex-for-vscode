const vscode = require('vscode')

const migrationSource = 'claude-code'
const completedMethod = 'externalAgentConfig/import/completed'

async function waitForImport(rpc, migrationItems) {
  const completed = new Map()
  let resolveCompletion
  let importId
  const completion = new Promise((resolve) => {
    resolveCompletion = resolve
  })
  const onNotification = ({ method, params }) => {
    if (method !== completedMethod) return
    if (!importId) completed.set(params.importId, params.itemTypeResults)
    else if (params.importId === importId) resolveCompletion(params.itemTypeResults)
  }
  const onDisconnect = () => resolveCompletion(undefined)
  rpc.on('notification', onNotification)
  rpc.on('disconnected', onDisconnect)
  const timer = setTimeout(onDisconnect, 120_000)
  try {
    ;({ importId } = await rpc.request('externalAgentConfig/import', { migrationItems, migrationSource }))
    return completed.get(importId) ?? (await completion)
  } finally {
    clearTimeout(timer)
    rpc.off('notification', onNotification)
    rpc.off('disconnected', onDisconnect)
  }
}

async function importClaudeChats(rpc, cwd) {
  const { items } = await rpc.request('externalAgentConfig/detect', {
    includeHome: true,
    cwds: [cwd],
    migrationSource,
    maxSessions: 500,
    maxSessionAgeDays: 3650,
  })
  const paths = new Set()
  const choices = []
  for (const item of items) {
    if (item.itemType !== 'SESSIONS') continue
    for (const session of item.details?.sessions ?? []) {
      if (paths.has(session.path)) continue
      paths.add(session.path)
      choices.push({ label: session.title || 'Untitled chat', description: session.cwd, item, session })
    }
  }
  if (!choices.length) {
    void vscode.window.showInformationMessage('Codex found no local Claude Code chats to import.')
    return false
  }

  const selected = await vscode.window.showQuickPick(choices, {
    title: 'Import Claude Code chats',
    placeHolder: 'Select the chats to copy into Codex',
    canPickMany: true,
    matchOnDescription: true,
    ignoreFocusOut: true,
  })
  if (!selected?.length) return false

  const grouped = new Map()
  for (const { item, session } of selected) {
    if (!grouped.has(item)) grouped.set(item, { ...item, details: { ...item.details, sessions: [] } })
    grouped.get(item).details.sessions.push(session)
  }
  const results = await vscode.window.withProgress(
    {
      location: vscode.ProgressLocation.Notification,
      title: 'Importing selected Claude Code chats',
    },
    () => waitForImport(rpc, [...grouped.values()]),
  )
  if (!results) {
    void vscode.window.showWarningMessage('Codex did not confirm the import. Check chat history before retrying.')
    return true
  }
  const imported = results.reduce((count, result) => count + result.successes.length, 0)
  const failed = results.reduce((count, result) => count + result.failures.length, 0)
  if (failed)
    void vscode.window.showWarningMessage(
      `Claude Code import added ${imported} chats. ${failed} could not be imported.`,
    )
  else
    void vscode.window.showInformationMessage(
      `Codex imported ${imported} Claude Code ${imported === 1 ? 'chat' : 'chats'}.`,
    )
  return imported > 0
}

module.exports = { importClaudeChats }
