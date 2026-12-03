const path = require('node:path')

const statusLabels = {
  idle: 'Idle',
  working: 'Working',
  waiting: 'Needs input',
  completed: 'Completed',
  interrupted: 'Stopped',
  failed: 'Failed',
}

function chatStatus(thread, outcome, waiting, active) {
  if (waiting || thread?.activeFlags?.length) return 'waiting'
  if (active || thread?.type === 'active' || (!thread && outcome === 'inProgress')) return 'working'
  if (thread?.type === 'systemError' || outcome === 'failed') return 'failed'
  if (outcome === 'interrupted') return 'interrupted'
  return outcome === 'completed' ? 'completed' : 'idle'
}

function shortName(value) {
  return value?.replace(/\s+/g, ' ').trim().slice(0, 56)
}

function commandLabels(actions, command = '') {
  const action = actions?.find((entry) => ['read', 'listFiles', 'search'].includes(entry.type))
  const file = shortName(path.basename(action?.path || action?.name || ''))
  if (action?.type === 'read')
    return { label: file ? `Read ${file}` : 'Read file', activity: file ? `Reading ${file}` : 'Reading a file' }
  if (action?.type === 'search') {
    const query = shortName(action.query)
    return {
      label: query ? `Search for ${query}` : 'Search files',
      activity: query ? `Searching for ${query}` : 'Searching files',
    }
  }
  if (action?.type === 'listFiles') return { label: file ? `List ${file}` : 'List files', activity: 'Listing files' }
  const unwrapped = command.replace(/^\S*\b(?:zsh|bash|sh)\s+-\w*c\s+['"]?/, '').trim()
  const check = /^(git (?:diff|status|log)|npm (?:run [\w:-]+|test)|pnpm (?:run [\w:-]+|test))\b/.exec(unwrapped)?.[0]
  return { label: check || 'Shell command', activity: check ? `Running ${check}` : 'Running a shell command' }
}

module.exports = { chatStatus, commandLabels, statusLabels }
