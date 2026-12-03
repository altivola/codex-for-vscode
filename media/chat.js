const vscode = acquireVsCodeApi()
const byId = (id) => document.getElementById(id)
const timeline = byId('timeline')
const turns = byId('turns')
const requests = byId('requests')
const prompt = byId('prompt')
const send = byId('send')
const cards = new Map()
const commandGroups = new Map()
const pending = new Map()
const submissions = new Map()
let loadingEarlier = false
let snapshot
let setup = { state: 'checking' }
const prior = vscode.getState() ?? {}
const state = { id: prior.id, drafts: prior.drafts ?? (prior.id ? { [prior.id]: prior.draft ?? '' } : {}) }
let binding
let pendingPastes = 0
let highlighted
const pasteNotice = byId('paste-notice')

function showPasteNotice(text) {
  pasteNotice.textContent = text
  pasteNotice.hidden = !text
}

function switchThread(data) {
  pendingPastes = 0
  showPasteNotice('')
  binding = data.binding
  if (state.id !== data.id || !snapshot) {
    state.id = data.id
    prompt.value = state.drafts[data.id] ?? ''
    snapshot = undefined
    loadingEarlier = false
    turns.replaceChildren()
    requests.replaceChildren()
    cards.clear()
    commandGroups.clear()
    highlighted = undefined
    pending.clear()
    byId('directory').textContent = ''
    byId('title').textContent = 'Loading chat'
    byId('status').textContent = ''
    for (const id of ['empty', 'error', 'activity', 'plan', 'review-plan', 'older', 'reconnect']) byId(id).hidden = true
    byId('attachments').replaceChildren()
    byId('attachments').signature = undefined
    byId('plan').signature = undefined
    byId('plan-editor').planId = undefined
  }
  renderSetup()
  byId('composer').hidden = !data.id
  if (data.quote && !prompt.value) insertQuote(data.quote)
  vscode.setState(state)
  updateComposer()
}

const setupSteps = {
  checking: ['Checking Codex…'],
  install: ['Install Codex to run chats in VS Code.', 'Install Codex'],
  installing: ['Installing Codex…'],
  reload: ['Reload VS Code to finish loading Codex.', 'Reload VS Code'],
  signIn: ['Connect your ChatGPT account to start chatting.', 'Sign in with ChatGPT'],
  startingLogin: ['Opening ChatGPT sign-in…'],
  signingIn: ['Finish signing in in your browser.', 'Cancel sign-in'],
  retry: ['Could not connect to Codex.', 'Check again'],
  ready: ['Opening chat…'],
}

function renderSetup() {
  byId('setup').hidden = Boolean(state.id)
  if (state.id) return
  const [message, label] = setupSteps[setup.state] ?? setupSteps.checking
  byId('setup-message').textContent = setup.message ?? message
  const action = byId('setup-action')
  action.textContent = label ?? ''
  action.hidden = !label
  byId('setup-help').hidden = !['install', 'reload', 'retry'].includes(setup.state) && !setup.message
}

function post(type, fields = {}) {
  vscode.postMessage({ type, binding, ...fields })
}

function element(tag, className, text) {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text) node.textContent = text
  return node
}

function saveDraft() {
  if (prompt.value) state.drafts[state.id] = prompt.value
  else delete state.drafts[state.id]
  vscode.setState(state)
}

const markdown = window.markdownit({ html: false }).disable('image')
const chatFilePattern = /^\.{0,2}\/(?!\/)[^?#]+$/
markdown.validateLink = (url) => /^https?:\/\//i.test(url) || chatFilePattern.test(url)
const renderLink =
  markdown.renderer.rules.link_open ??
  ((tokens, index, options, _env, renderer) => renderer.renderToken(tokens, index, options))
markdown.renderer.rules.link_open = (tokens, index, options, env, renderer) => {
  const token = tokens[index]
  const href = token.attrGet('href')
  if (href && chatFilePattern.test(href)) {
    token.attrSet('data-chat-file', href)
    token.attrSet('href', '#')
  }
  return renderLink(tokens, index, options, env, renderer)
}
timeline.addEventListener('click', (event) => {
  const file = event.target.closest('a[data-chat-file]')
  if (!file) return
  event.preventDefault()
  post('openChatFile', { link: file.dataset.chatFile })
})

function insertQuote(text) {
  if (!text) return
  const quoted = text
    .trim()
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n')
  prompt.value += `${(prompt.value ? '\n\n' : '') + quoted}\n\n`
  saveDraft()
  updateComposer()
  prompt.focus()
}

function replyExcerpt(card) {
  const selection = window.getSelection()
  if (
    selection?.toString().trim() &&
    card.body.contains(selection.anchorNode) &&
    card.body.contains(selection.focusNode)
  ) {
    return selection.toString()
  }
  return card.text ?? ''
}

function formatMessage(body, text = '') {
  body.classList.add('markdown')
  body.innerHTML = markdown.render(text)
}

function renderItem(item, key, turn) {
  const turnId = turn.id
  let card = cards.get(key)
  const tool = !['userMessage', 'agentMessage', 'plan'].includes(item.type)
  if (!card) {
    const node = element(tool ? 'details' : 'article', tool ? 'tool' : `message ${item.type}`)
    const label = element(tool ? 'summary' : 'div', 'item-label')
    const body = element(tool ? 'pre' : 'div', 'item-body')
    node.append(label, body)
    card = { node, label, body }
    if (item.type === 'commandExecution') {
      card.command = element('pre', 'command-input')
      label.after(card.command)
    }
    if (item.type === 'userMessage') {
      const fork = element('button', 'fork', 'Fork from here')
      fork.type = 'button'
      fork.title = 'Open a new chat with the conversation up to this message'
      fork.addEventListener('click', () => post('forkHere', { turnId }))
      label.append(fork)
      card.speaker = element('span', '', 'You')
      label.prepend(card.speaker)
    }
    if (item.type === 'agentMessage') {
      card.speaker = element('span', '', 'Codex')
      const copy = element('button', 'copy-reply', 'Copy')
      copy.type = 'button'
      copy.title = 'Copy this reply'
      copy.addEventListener('click', () => post('copyReply', { turnId, itemId: item.id }))
      const quote = element('button', 'reply-action', 'Quote')
      quote.type = 'button'
      quote.addEventListener('mousedown', (event) => event.preventDefault())
      quote.addEventListener('click', () => insertQuote(replyExcerpt(card).slice(0, 12_000)))
      const branch = element('button', 'reply-action', 'Branch')
      branch.type = 'button'
      branch.title = 'Ask a follow-up in a separate chat'
      branch.addEventListener('mousedown', (event) => event.preventDefault())
      branch.addEventListener('click', () =>
        post('branchReply', { turnId, quote: replyExcerpt(card).slice(0, 12_000) }),
      )
      card.branch = branch
      label.append(card.speaker, copy, quote, branch)
    }
    if (card.speaker) {
      card.time = element('time', 'message-time')
      card.time.hidden = true
      card.speaker.after(card.time)
    }
    if (item.type === 'fileChange') {
      card.patch = element('button', 'patch', 'Review changes in editor')
      card.patch.type = 'button'
      card.patch.addEventListener('click', () => post('patch', { turnId, itemId: item.id }))
      node.append(card.patch)
    }
    cards.set(key, card)
  }
  if (tool) {
    const name = item.label || { commandExecution: 'Command', fileChange: 'File changes' }[item.type] || 'Tool'
    const status =
      item.status === 'inProgress'
        ? ' · Running'
        : item.exitCode != null && item.exitCode !== 0
          ? ` · Exit ${item.exitCode}`
          : ['failed', 'declined'].includes(item.status)
            ? ` · ${item.status}`
            : ''
    card.label.textContent = name + status
    card.node.dataset.state = toolState(item)
    if (card.command) {
      card.command.textContent = item.command ?? ''
      card.command.hidden = !item.command
    }
  } else if (item.type === 'plan') {
    card.label.textContent = 'Plan'
  }
  const timestamp = item.type === 'userMessage' ? turn.startedAt : turn.completedAt
  if (card.time && timestamp && timestamp !== card.timestamp) {
    const date = new Date(timestamp * 1000)
    card.timestamp = timestamp
    card.time.dateTime = date.toISOString()
    card.time.title = date.toLocaleString()
    card.time.textContent = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    card.time.hidden = false
  }
  if (card.text !== item.text) {
    card.text = item.text
    if (item.type === 'agentMessage' || item.type === 'plan') formatMessage(card.body, item.text)
    else card.body.textContent = item.text ?? ''
  }
  card.body.hidden = !item.text
  if (card.patch) card.patch.hidden = !item.text
  if (card.branch) card.branch.hidden = turn.status !== 'completed'
  return card.node
}

function toolState(item) {
  if (item.status === 'inProgress') return 'working'
  if (['failed', 'declined'].includes(item.status) || (item.exitCode != null && item.exitCode !== 0)) return 'failed'
  return 'completed'
}

function renderCommandGroup(key, items, nodes) {
  let group = commandGroups.get(key)
  if (!group) {
    const node = element('details', 'tool command-group')
    const summary = element('summary', 'item-label')
    const body = element('div', 'command-group-body')
    node.append(summary, body)
    group = { node, summary, body }
    commandGroups.set(key, group)
  }
  const states = items.map(toolState)
  const running = states.includes('working')
  const failures = states.filter((state) => state === 'failed').length
  group.summary.textContent = `${running ? 'Running' : 'Ran'} ${items.length} commands${failures ? ` · ${failures} failed` : ''}`
  group.node.dataset.state = running ? 'working' : failures ? 'failed' : 'completed'
  align(group.body, nodes)
  return group.node
}

function align(parent, nodes) {
  let current = parent.firstChild
  for (const node of nodes) {
    if (node === current) current = current.nextSibling
    else parent.insertBefore(node, current)
  }
  while (current) {
    const next = current.nextSibling
    current.remove()
    current = next
  }
}

function renderRequest(request) {
  const card = element('section', 'request')
  card.append(element('h2', '', request.label))
  if (request.reason) card.append(element('p', '', request.reason))
  if (request.details) card.append(element('pre', '', request.details))
  const actions = element('div', 'request-actions')
  const accept = element('button', 'primary', request.kind === 'questions' ? 'Send answers' : 'Allow once')
  const decline = element('button', '', request.kind === 'questions' ? 'Skip' : 'Deny')
  if (request.kind === 'questions') {
    const inputs = request.questions.map((question) => {
      const label = element('label', 'question', question.question)
      const input = element('input')
      if (question.options?.length) {
        const choices = element('datalist')
        choices.id = `choices-${crypto.randomUUID()}`
        input.setAttribute('list', choices.id)
        for (const option of question.options) {
          const choice = element('option', '', option.description)
          choice.value = option.label
          choices.append(choice)
        }
        label.append(choices)
      }
      label.append(input)
      card.append(label)
      return [question.id, input]
    })
    accept.addEventListener('click', () =>
      post('answer', {
        id: request.id,
        answers: Object.fromEntries(inputs.map(([id, input]) => [id, input.value])),
      }),
    )
    decline.addEventListener('click', () => post('answer', { id: request.id, answers: {} }))
  } else {
    accept.addEventListener('click', () => post('answer', { id: request.id, accept: true }))
    decline.addEventListener('click', () => post('answer', { id: request.id, accept: false }))
  }
  if (request.kind === 'patch' && request.itemId) {
    const review = element('button', '', 'Review changes')
    review.type = 'button'
    review.addEventListener('click', () => post('patch', { turnId: request.turnId, itemId: request.itemId }))
    actions.append(review)
  }
  actions.append(decline, accept)
  card.append(actions)
  return card
}

function updateComposer() {
  send.disabled =
    !snapshot?.connected ||
    snapshot.busy ||
    submissions.has(state.id) ||
    pendingPastes > 0 ||
    (!prompt.value.trim() && !snapshot.attachments.length)
  send.textContent = snapshot?.active ? '↪' : '↑'
  send.setAttribute('aria-label', snapshot?.active ? 'Steer the current turn' : 'Send message')
  byId('stop').hidden = !snapshot?.active
  byId('stop').disabled = Boolean(snapshot?.busy)
  const controlsDisabled = !snapshot?.connected || snapshot.busy || snapshot.active
  const model = byId('options')
  const effort = snapshot?.effort
  const modelLabel = [snapshot?.model, effort && effort[0].toUpperCase() + effort.slice(1)].filter(Boolean).join(' · ')
  model.disabled = controlsDisabled
  model.textContent = modelLabel || 'Model'
  model.title = modelLabel ? `${modelLabel}. Choose model and reasoning.` : 'Choose model and reasoning'
  const permission = byId('permission')
  permission.disabled = controlsDisabled
  const profiles = { ':workspace': 'Workspace', ':read-only': 'Read only', ':danger-full-access': 'Full access' }
  permission.textContent =
    snapshot?.mode ||
    (snapshot?.autoPermissions ? 'Auto' : profiles[snapshot?.permissionProfile] || snapshot?.permissionProfile) ||
    'Default'
  permission.title = 'Change chat mode or permissions'
  byId('attach').disabled = !snapshot?.connected
  byId('hint').textContent = snapshot?.active ? 'Steering' : ''
  if (snapshot?.focusShortcut) prompt.placeholder = `Message Codex · ${snapshot.focusShortcut} to focus`
  const usage = snapshot?.contextUsage
  const meter = byId('context-usage')
  meter.disabled = !snapshot?.connected
  meter.textContent = usage ? `${Math.round((100 * usage.input) / usage.limit)}%` : '◷'
  meter.title = usage
    ? `${usage.input.toLocaleString()} input tokens in the last request, ${usage.limit.toLocaleString()} context limit`
    : 'Chat status and context usage'
  send.title = snapshot?.useCtrlEnterToSend
    ? 'Cmd/Ctrl+Enter to send. Enter for a new line.'
    : 'Enter to send. Shift+Enter for a new line.'
}

function render(data) {
  const oldHeight = timeline.scrollHeight
  const oldTop = timeline.scrollTop
  const pinned = oldHeight - oldTop - timeline.clientHeight < 50
  snapshot = data
  byId('title').textContent = data.title
  byId('directory').textContent = data.cwd
  byId('directory').title = data.cwd
  const status = byId('status')
  const statusText = !data.connected
    ? 'Disconnected'
    : data.busy && data.status === 'idle'
      ? 'Loading'
      : data.statusLabel
  if (status.textContent !== statusText) status.textContent = statusText
  status.dataset.state = data.connected ? data.status : 'disconnected'
  const activity = byId('activity')
  const activityText = data.connected ? (data.activity ?? '') : ''
  if (activity.textContent !== activityText) activity.textContent = activityText
  activity.hidden = !activityText
  const error = byId('error')
  error.textContent = data.error ?? ''
  error.hidden = !data.error
  byId('reconnect').hidden = data.connected
  byId('older').hidden = !data.more
  byId('older').disabled = data.busy
  byId('empty').hidden = data.turns.length > 0 || data.busy || !data.connected
  renderPlan(data.plan)
  reviewPlan(data)
  renderAttachments(data.attachments)
  const used = new Set()
  const usedGroups = new Set()
  const nodes = []
  for (const turn of data.turns) {
    const commands = []
    const commandNodes = []
    function flushCommands() {
      if (commands.length === 1) nodes.push(commandNodes[0])
      if (commands.length > 1) {
        const key = `${turn.id}/${commands[0].id}`
        nodes.push(renderCommandGroup(key, commands, commandNodes))
        usedGroups.add(key)
      }
      commands.length = 0
      commandNodes.length = 0
    }
    for (const item of turn.items) {
      const key = `${turn.id}/${item.id}`
      used.add(key)
      const node = renderItem(item, key, turn)
      if (item.type === 'commandExecution') {
        commands.push(item)
        commandNodes.push(node)
      } else {
        flushCommands()
        nodes.push(node)
      }
    }
    flushCommands()
    if (turn.status === 'interrupted' || turn.status === 'failed') {
      nodes.push(
        element('div', 'turn-note', turn.error || (turn.status === 'interrupted' ? 'Turn interrupted' : 'Turn failed')),
      )
    }
  }
  align(turns, nodes)
  for (const key of cards.keys()) if (!used.has(key)) cards.delete(key)
  for (const key of commandGroups.keys()) if (!usedGroups.has(key)) commandGroups.delete(key)
  const activeRequests = new Set()
  for (const request of data.approvals) {
    const key = String(request.id)
    activeRequests.add(key)
    if (!pending.has(key)) pending.set(key, renderRequest(request))
  }
  for (const key of pending.keys()) if (!activeRequests.has(key)) pending.delete(key)
  align(requests, [...pending.values()])
  updateComposer()

  if (loadingEarlier && !data.busy) {
    timeline.scrollTop = oldTop + timeline.scrollHeight - oldHeight
    loadingEarlier = false
  } else if (pinned && !loadingEarlier) {
    timeline.scrollTop = timeline.scrollHeight
  }
}

function renderPlan(plan) {
  const region = byId('plan')
  const signature = JSON.stringify(plan)
  if (region.signature === signature) return
  region.signature = signature
  region.hidden = !plan?.steps?.length
  if (region.hidden) {
    region.replaceChildren()
    return
  }
  const list = element('ul')
  for (const step of plan.steps) {
    const item = element('li', '', step.step)
    item.dataset.status = step.status
    const label = { completed: 'Done', inProgress: 'In progress', pending: 'Pending' }[step.status]
    if (label) item.append(element('span', 'step-status', label))
    list.append(item)
  }
  region.replaceChildren(element('h2', '', 'Plan'))
  if (plan.explanation) region.append(element('p', '', plan.explanation))
  region.append(list)
}

function reviewPlan(data) {
  const region = byId('review-plan')
  const editor = byId('plan-editor')
  const plan = data.turns.at(-1)?.items.findLast((item) => item.type === 'plan' && item.text)
  region.hidden = data.mode !== 'Plan' || !plan || data.active
  byId('approve-plan').disabled = data.busy
  if (region.hidden || editor.planId === plan.id) return
  region.open = false
  editor.planId = plan.id
  editor.value = plan.text
}

function renderAttachments(attachments) {
  const region = byId('attachments')
  const signature = JSON.stringify(attachments)
  if (region.signature === signature) return
  region.signature = signature
  region.replaceChildren(
    ...attachments.map((item) => {
      const button = element('button', 'attachment', `${item.label} ×`)
      button.type = 'button'
      button.title = `Remove ${item.label}`
      button.addEventListener('click', () => post('removeContext', { id: item.id }))
      return button
    }),
  )
}

function addPastedImages(event, transfer) {
  if (!transfer) return
  const files = [...transfer.files]
  const items = [...transfer.items]
  let images = files.filter((file) => file.type.startsWith('image/'))
  if (!images.length) {
    images = items
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter(Boolean)
  }
  if (!images.length) return
  event.preventDefault()
  showPasteNotice('')
  const currentBinding = binding
  if (images.length > 4) showPasteNotice('Up to four images per message can be pasted or dropped.')
  for (const image of images.slice(0, 4)) {
    if (image.size > Number(prompt.dataset.imageLimit)) {
      showPasteNotice('Pasted images must be 10 MiB or smaller.')
      continue
    }
    if (pendingPastes >= 4) break
    pendingPastes++
    const reader = new FileReader()
    reader.onload = () => {
      if (binding === currentBinding) post('pasteImage', { url: reader.result })
    }
    reader.onerror = () => {
      if (binding !== currentBinding) return
      pendingPastes--
      showPasteNotice('Could not read the pasted image.')
      updateComposer()
    }
    reader.readAsDataURL(image)
  }
  updateComposer()
}

prompt.addEventListener('paste', (event) => addPastedImages(event, event.clipboardData))
byId('composer').addEventListener('dragover', (event) => {
  if ([...(event.dataTransfer?.items ?? [])].some((item) => item.kind === 'file' && item.type.startsWith('image/'))) {
    event.preventDefault()
  }
})
byId('composer').addEventListener('drop', (event) => addPastedImages(event, event.dataTransfer))

prompt.addEventListener('input', () => {
  saveDraft()
  updateComposer()
})
prompt.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !event.isComposing && snapshot?.active && !snapshot.busy) {
    event.preventDefault()
    post('stop')
    return
  }
  if (event.key === '/' && !event.isComposing && !prompt.value && snapshot?.connected) {
    event.preventDefault()
    post('slash')
    return
  }
  if (
    event.key === '@' &&
    !event.isComposing &&
    snapshot?.connected &&
    (prompt.selectionStart === 0 || /\s/.test(prompt.value[prompt.selectionStart - 1]))
  ) {
    event.preventDefault()
    post('context', { fileOnly: true })
    return
  }
  const enterSends = !snapshot?.useCtrlEnterToSend || event.ctrlKey || event.metaKey
  if (event.key === 'Enter' && enterSends && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    byId('composer').requestSubmit()
  }
})
byId('composer').addEventListener('submit', (event) => {
  event.preventDefault()
  if (send.disabled) return
  const requestId = crypto.randomUUID()
  submissions.set(state.id, requestId)
  updateComposer()
  timeline.scrollTop = timeline.scrollHeight
  post('send', { requestId, text: prompt.value, attachments: snapshot.attachments.map((item) => item.id) })
})
byId('setup-action').addEventListener('click', () => post('setupAction'))
byId('setup-help').addEventListener('click', () => post('setupHelp'))
byId('history').addEventListener('click', () => post('find'))
byId('slash').addEventListener('click', () => post('slash'))
byId('approve-plan').addEventListener('click', () => post('approvePlan', { text: byId('plan-editor').value }))
byId('attach').addEventListener('click', () => post('context'))
byId('options').addEventListener('click', () => post('configure'))
byId('permission').addEventListener('click', () => post('permissions'))
byId('context-usage').addEventListener('click', () => post('status'))
byId('stop').addEventListener('click', () => post('stop'))
byId('reconnect').addEventListener('click', () => post('reconnect'))
byId('older').addEventListener('click', () => {
  loadingEarlier = true
  post('older')
})
window.addEventListener('message', (event) => {
  const data = event.data
  if (data.type === 'thread') return switchThread(data)
  if (data.type === 'setup' && data.binding === binding) {
    setup = data
    renderSetup()
  }
  if (data.type === 'focus' && data.binding === binding) prompt.focus()
  if (data.type === 'toggleFocus' && data.binding === binding) {
    if (document.hasFocus() && document.activeElement === prompt) {
      prompt.blur()
      post('leaveComposer')
    } else prompt.focus()
  }
  if (data.type === 'snapshot' && data.binding === binding) render(data)
  if (data.type === 'reveal' && data.binding === binding) {
    highlighted?.classList.remove('found-message')
    highlighted = cards.get(`${data.turnId}/${data.itemId}`)?.node
    if (highlighted) {
      highlighted.classList.add('found-message')
      highlighted.scrollIntoView({ block: 'center' })
    }
  }
  if (data.type === 'pasteResult' && data.binding === binding) {
    pendingPastes = Math.max(0, pendingPastes - 1)
    if (data.error) showPasteNotice(data.error)
    updateComposer()
  }
  if (data.type !== 'sent' && data.type !== 'sendFailed') return
  if (submissions.get(data.id) !== data.requestId) return
  submissions.delete(data.id)
  if (data.type === 'sent' && state.drafts[data.id] === data.text) {
    delete state.drafts[data.id]
    vscode.setState(state)
  }
  if (data.id === state.id) {
    if (data.type === 'sent' && prompt.value === data.text) prompt.value = ''
    updateComposer()
  }
})
post('ready')
