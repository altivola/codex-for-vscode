const vscode = require('vscode')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { randomBytes } = require('node:crypto')
const { AppServer } = require('./rpc')
const { Session, title } = require('./session')
const { imageInput, MAX_PASTED_IMAGE_BYTES } = require('./images')
const { showMcp, showPlugins } = require('./actions')
const { pickHistory, pickOccurrence } = require('./history')
const { importClaudeChats } = require('./import-chats')
const { showUsage, updateUsageBar, showAccountSummary } = require('./usage')
const { listGroups, manageGroups } = require('./session-groups')
const { pickSessionFilters, sessionItems } = require('./session-tree')
const { patchSides } = require('./diffs')

const VIEW = 'codexForVscode.chat'
const ROOT = 'codexForVscode'
const OFFICIAL_CODEX = 'openai.chatgpt'
const THREAD_FILTER = { sortKey: 'updated_at', sourceKinds: ['cli', 'vscode', 'appServer'], currentAccountOnly: true }

class MissingCodexError extends Error {}

function executable() {
  const configured = vscode.workspace.getConfiguration(ROOT).get('executable', '').trim()
  if (configured) {
    if (!path.isAbsolute(configured)) throw new Error('Set the Codex executable to an absolute path.')
    return configured
  }

  const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
  const target = `${process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`
  const official = vscode.extensions.getExtension(OFFICIAL_CODEX)
  const candidates = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(path.isAbsolute)
    .map((directory) => path.join(directory, name))
  if (official) candidates.push(path.join(official.extensionPath, 'bin', target, name))
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK)
      return candidate
    } catch {
      // Try the next installation.
    }
  }
  throw new MissingCodexError('Install Codex or set Codex for VS Code: Executable in Settings.')
}

function defaultCwd() {
  const editor = vscode.window.activeTextEditor
  const folders = vscode.workspace.workspaceFolders ?? []
  const active = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)
  return active?.uri.fsPath ?? folders[0]?.uri.fsPath ?? os.homedir()
}

function attachPanel(panel, context, setupOnly) {
  const media = vscode.Uri.joinPath(context.extensionUri, 'media')
  const markdown = vscode.Uri.file(require.resolve('markdown-it/browser'))
  const markdownRoot = vscode.Uri.joinPath(markdown, '..')
  panel.webview.options = { enableScripts: true, localResourceRoots: [media, markdownRoot] }
  const url = (name) => panel.webview.asWebviewUri(vscode.Uri.joinPath(media, name))
  const source = panel.webview.cspSource
  const nonce = randomBytes(16).toString('base64')
  panel.webview.html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${source}; script-src 'nonce-${nonce}';">
<link rel="stylesheet" href="${url('chat.css')}">
<title>Codex for VS Code</title>
</head>
<body>
<header class="session-header"${setupOnly ? ' hidden' : ''}>
  <div class="identity">
    <span class="mark" aria-hidden="true">&gt;_</span>
    <div class="workspace"><h1 id="title">New session</h1><span id="directory"></span></div>
  </div>
  <button type="button" id="history" title="Find a saved chat" aria-label="Find a saved chat">History</button>
  <span id="status" role="status"></span>
</header>
<main id="timeline" aria-label="Conversation">
  <div class="conversation">
    <button type="button" id="older" hidden>Load earlier turns</button>
    <section id="setup" class="setup" aria-labelledby="setup-title"${setupOnly ? '' : ' hidden'}>
      <h2 id="setup-title">Get started</h2>
      <p id="setup-message" role="status">Checking Codex…</p>
      <button type="button" id="setup-action" hidden></button>
      <button type="button" id="setup-help" hidden>Standalone CLI setup</button>
    </section>
    <p id="empty" hidden>What are we working on?</p>
    <section id="plan" hidden aria-label="Plan"></section>
    <div id="turns"></div>
    <details id="review-plan" hidden>
      <summary>Review plan</summary>
      <textarea id="plan-editor" aria-label="Edit Codex plan" rows="8"></textarea>
      <button type="button" id="approve-plan">Implement plan</button>
    </details>
    <div id="requests"></div>
  </div>
</main>
<footer>
  <div class="bottom">
    <div id="activity" role="status" hidden></div>
    <div id="error" role="alert" hidden></div>
    <div id="paste-notice" role="status" hidden></div>
    <form id="composer" hidden>
      <label class="sr-only" for="prompt">Message Codex</label>
      <textarea id="prompt" rows="2" data-image-limit="${MAX_PASTED_IMAGE_BYTES}" placeholder="Message Codex"></textarea>
      <div id="attachments" class="attachments"></div>
      <div class="actions">
        <button type="button" id="attach" class="tool-button" aria-label="Add context" title="Add files, images, or editor selection">+</button>
        <button type="button" id="slash" class="tool-button" aria-label="Chat commands" title="Chat commands">/</button>
        <button type="button" id="context-usage" class="tool-button" aria-label="Chat status and context usage" title="Chat status and context usage">◷</button>
        <button type="button" id="options" title="Choose model and reasoning">Model</button>
        <span id="hint"></span>
        <button type="button" id="permission" title="Change chat mode or permissions">Default</button>
        <button type="button" id="reconnect" hidden>Reconnect</button>
        <button type="button" id="stop" hidden>Stop</button>
        <button type="submit" id="send" aria-label="Send message" disabled>↑</button>
      </div>
    </form>
  </div>
</footer>
<script nonce="${nonce}" src="${panel.webview.asWebviewUri(markdown)}"></script>
<script nonce="${nonce}" src="${url('chat.js')}"></script>
</body>
</html>`
}

function activate(context) {
  const output = vscode.window.createOutputChannel('Codex for VS Code')
  /** @type {vscode.EventEmitter<void>} */
  const change = new vscode.EventEmitter()
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50)
  status.text = '$(comment-discussion) Altivola'
  status.tooltip = 'Open Altivola Codex chat'
  status.command = `${ROOT}.focus`
  status.show()
  const usageBar = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 49)
  usageBar.command = `${ROOT}.usage`
  updateUsageBar(usageBar)
  usageBar.show()
  const sessions = new Map()
  let server
  let accountView
  let account
  let limits
  let usageReady = false
  let usageRevision = 0
  let accountRevision = 0
  let threads = []
  let groups = []
  let filters = context.workspaceState.get('sessionFilters', [])
  const unread = new Set(context.workspaceState.get('unreadSessions', []))
  const outcomes = new Map(context.workspaceState.get('sessionOutcomes', []))
  let cursor
  let loaded = false
  let listVersion = 0
  let refreshTimer
  let setupTarget
  let lastEditor = vscode.window.activeTextEditor
  let lastChat
  const patches = new Map()
  const closedTabs = []
  let importing = false
  let setup = { state: 'checking', message: undefined }
  let setupCheck
  let startingChat = false
  let loginId
  let setupAction = false

  function markUnread(id, value) {
    if (value === unread.has(id)) return
    if (value) unread.add(id)
    else unread.delete(id)
    void context.workspaceState.update('unreadSessions', [...unread]).then(undefined, logError)
    change.fire()
  }

  function focusSession(session) {
    lastChat = session
    markUnread(session.thread.id, false)
    if (filters.includes('active')) change.fire()
  }

  function sendBinding(target, session) {
    target.session = session
    target.reveal = undefined
    target.binding = randomBytes(12).toString('hex')
    void target.webview.postMessage({
      type: 'thread',
      id: session?.thread.id,
      binding: target.binding,
      quote: session?.quote,
    })
    if (session) session.quote = undefined
    if (session) {
      publish(session)
      if (target.focus) {
        target.focus = false
        void target.webview.postMessage({ type: 'focus', binding: target.binding })
      }
    } else {
      publishSetup()
    }
  }

  function publishTo(target, session) {
    if (!target?.ready || target.session !== session) return
    void target.webview.postMessage({
      type: 'snapshot',
      binding: target.binding,
      ...session.snapshot(),
      connected: Boolean(server && !server.closed),
      focusShortcut: process.platform === 'darwin' ? '⌘⌥C' : 'Ctrl+Alt+C',
      useCtrlEnterToSend: vscode.workspace.getConfiguration(ROOT).get('useCtrlEnterToSend', false),
    })
    if (target.reveal) {
      void target.webview.postMessage({ type: 'reveal', binding: target.binding, ...target.reveal })
      target.reveal = undefined
    }
  }

  function publish(session) {
    if (session.publishTimer) return
    session.publishTimer = setTimeout(() => {
      session.publishTimer = undefined
      if (session.panel) session.panel.title = title(session.thread)
      publishTo(session.editor, session)
    }, 35)
  }

  function publishAccount() {
    updateUsageBar(usageBar, limits)
    if (accountView) showAccountSummary(accountView.webview, context.extensionUri, account, limits, usageReady)
  }

  function publishSetup() {
    if (setupTarget?.ready) {
      void setupTarget.webview.postMessage({ type: 'setup', binding: setupTarget.binding, ...setup })
    }
  }

  function setSetup(state, message = undefined) {
    setup = { state, message }
    publishSetup()
  }

  function checkSetup(force = false) {
    if (setupCheck) return setupCheck
    if (!force && setup.state === 'ready' && server && !server.closed) return Promise.resolve(true)
    if (setupAction || loginId) return Promise.resolve(false)
    setSetup('checking')
    setupCheck = request('account/read', { refreshToken: false }, 10_000)
      .then((identity) => {
        const ready = Boolean(identity.account) || identity.requiresOpenaiAuth === false
        setSetup(ready ? 'ready' : 'signIn')
        return ready
      })
      .catch((error) => {
        logError(error)
        setSetup(error instanceof MissingCodexError ? 'install' : 'retry')
        return false
      })
      .finally(() => {
        setupCheck = undefined
      })
    return setupCheck
  }

  async function continueSetup() {
    if (!(await checkSetup(true)) || !setupTarget || startingChat) return
    const target = setupTarget
    startingChat = true
    try {
      await createSession()
      target.view.dispose()
    } catch (error) {
      logError(error)
      setSetup('retry', 'Could not open a chat. Try again.')
    } finally {
      startingChat = false
    }
  }

  async function setupStep() {
    if (setupAction) return
    if (setup.state === 'retry') return continueSetup()
    if (setup.state === 'reload') return vscode.commands.executeCommand('workbench.action.reloadWindow')
    if (setup.state === 'signingIn' && loginId) {
      const id = loginId
      await request('account/login/cancel', { loginId: id })
      if (loginId === id) loginId = undefined
      await continueSetup()
      return
    }
    if (setup.state !== 'install' && setup.state !== 'signIn') return
    const install = setup.state === 'install'
    setupAction = true
    setSetup(install ? 'installing' : 'startingLogin')
    try {
      if (install) {
        await vscode.commands.executeCommand('workbench.extensions.installExtension', OFFICIAL_CODEX, { enable: true })
      } else {
        const response = await request('account/login/start', { type: 'chatgpt' })
        const uri = vscode.Uri.parse(response.authUrl)
        if (response.type !== 'chatgpt' || !response.loginId || uri.scheme !== 'https')
          throw new Error('Codex did not return a browser sign-in link.')
        loginId = response.loginId
        setSetup('signingIn')
        if (!(await vscode.env.openExternal(uri))) throw new Error('Could not open the browser.')
      }
    } catch (error) {
      logError(error)
      if (loginId) {
        const id = loginId
        loginId = undefined
        void request('account/login/cancel', { loginId: id }).catch(logError)
      }
      setSetup(
        install ? 'install' : 'signIn',
        install
          ? 'Could not install Codex. Try again or use the standalone CLI.'
          : 'Could not start sign-in. Try again.',
      )
      return
    } finally {
      setupAction = false
    }
    if (install) {
      await continueSetup()
      if (setup.state === 'install') setSetup('reload')
    }
  }

  function connect() {
    if (server && !server.closed) return server
    const rpc = new AppServer(executable(), { cwd: os.homedir() })
    server = rpc
    rpc.on('diagnostic', (chunk) => output.append(chunk))
    rpc.on('disconnected', (error) => {
      output.appendLine(error.message)
      if (server !== rpc) return
      server = undefined
      loginId = undefined
      setSetup('retry')
      account = undefined
      limits = undefined
      usageReady = true
      publishAccount()
      for (const thread of threads) {
        if (thread.status?.type === 'active') thread.status = { type: 'notLoaded' }
      }
      for (const session of sessions.values()) {
        session.resumed = false
        session.activeTurn = undefined
        session.thread.status = { type: 'notLoaded' }
        session.historyLoaded = false
        session.cursor = undefined
        session.approvals.clear()
        session.error = error.message
        publish(session)
      }
      change.fire()
    })
    rpc.on('serverRequest', (message) => {
      const session = sessions.get(message.params?.threadId)
      const methods = {
        'item/commandExecution/requestApproval': 'command',
        'item/fileChange/requestApproval': 'patch',
        'item/permissions/requestApproval': 'permissions',
        'item/tool/requestUserInput': 'questions',
      }
      const kind = methods[message.method]
      if (!session || !kind) {
        if (message.method === 'mcpServer/elicitation/request') {
          rpc.respond(message.id, { action: 'decline', content: null, _meta: null })
        } else {
          rpc.reject(message.id, 'This request is unavailable in Codex for VS Code.')
        }
        return
      }
      const { turnId, itemId, reason, command, cwd, grantRoot, permissions, questions, networkApprovalContext } =
        message.params
      const item = session.turns.get(turnId)?.items.get(itemId)
      const label = {
        command: 'Run a command',
        patch: 'Apply file changes',
        permissions: 'Grant permissions for this turn',
        questions: 'Codex has a question',
      }
      const details =
        kind === 'permissions'
          ? JSON.stringify(permissions, null, 2)
          : [
              command ?? item?.label,
              cwd ?? grantRoot,
              networkApprovalContext?.host,
              item?.type === 'fileChange' ? item.text : null,
            ]
              .filter(Boolean)
              .join('\n')
      session.approvals.set(String(message.id), {
        id: message.id,
        turnId,
        itemId,
        kind,
        label: label[kind],
        reason,
        details,
        permissions,
        questions,
      })
      publish(session)
      change.fire()
      if (!session.panel)
        void vscode.window
          .showInformationMessage(`Codex needs input in ${title(session.thread)}.`, 'Open Session')
          .then((choice) => {
            if (choice) return openSession(session.thread.id)
          })
    })
    rpc.on('notification', ({ method, params }) => {
      if (
        method === 'account/rateLimits/updated' &&
        (!params.rateLimits.limitId || params.rateLimits.limitId === 'codex')
      ) {
        usageRevision++
        limits = params.rateLimits
        usageReady = true
        publishAccount()
      }
      if (method === 'account/updated') {
        account = undefined
        limits = undefined
        usageReady = false
        usageRevision++
        publishAccount()
        void refreshUsage(rpc)
        if (!loginId && setupTarget) void report(continueSetup)
      }
      if (method === 'account/login/completed' && loginId && params.loginId === loginId) {
        loginId = undefined
        setupAction = false
        if (params.success) void report(continueSetup)
        else setSetup('signIn', 'Sign-in did not finish. Try again.')
      }
      const session = sessions.get(params?.threadId ?? params?.thread?.id)
      if (method === 'thread/name/updated' && session) {
        session.thread.name = params.threadName
        publish(session)
        change.fire()
      }
      if (session?.receive(method, params)) publish(session)
      if (session && method === 'turn/completed') rememberOutcome(session)
      if (session && method === 'turn/completed' && !session.panel?.active) markUnread(session.thread.id, true)
      if (method === 'thread/deleted' && params?.threadId) forgetSession(params.threadId)
      if (method === 'thread/status/changed') {
        if (session) {
          session.thread.status = params.status
          publish(session)
        }
        const stored = threads.find((thread) => thread.id === params.threadId)
        if (stored) stored.status = params.status
        change.fire()
      }
      if (method === 'turn/started' || method === 'turn/completed' || method === 'serverRequest/resolved') change.fire()
      if (
        method === 'turn/completed' ||
        method === 'thread/name/updated' ||
        method === 'thread/section/changed' ||
        method === 'thread/deleted'
      ) {
        clearTimeout(refreshTimer)
        refreshTimer = setTimeout(() => void refresh().catch(logError), 250)
      }
    })
    void rpc.ready.then(() => refreshUsage(rpc)).catch(logError)
    return rpc
  }

  async function refreshUsage(rpc) {
    const accountRequest = ++accountRevision
    const rateRequest = ++usageRevision
    const [identity, rate] = await Promise.allSettled([
      rpc.request('account/read', { refreshToken: false }),
      rpc.request('account/rateLimits/read', {}),
    ])
    if (server !== rpc || accountRequest !== accountRevision) return
    if (identity.status === 'fulfilled') account = identity.value.account
    else logError(identity.reason)
    if (rate.status === 'fulfilled' && rateRequest === usageRevision) {
      limits = rate.value.rateLimitsByLimitId?.codex ?? rate.value.rateLimits
    } else if (rate.status === 'rejected') logError(rate.reason)
    usageReady = true
    publishAccount()
  }

  async function request(method, params, timeout) {
    const rpc = connect()
    try {
      await rpc.ready
    } catch (error) {
      rpc.close(error)
      throw error
    }
    return rpc.request(method, params, timeout)
  }

  function logError(error) {
    output.appendLine(error.message)
  }

  function rememberOutcome(session) {
    const outcome = session.latestTurn?.status
    const id = session.thread.id
    if (!['completed', 'interrupted', 'failed'].includes(outcome) || outcomes.get(id) === outcome) return
    outcomes.delete(id)
    outcomes.set(id, outcome)
    if (outcomes.size > 200) outcomes.delete(outcomes.keys().next().value)
    void context.workspaceState.update('sessionOutcomes', [...outcomes]).then(undefined, logError)
  }

  async function refresh(more = false) {
    const version = ++listVersion
    const [response, availableGroups] = await Promise.all([
      request('thread/list', { limit: 50, cursor: more ? cursor : undefined, ...THREAD_FILTER }),
      more
        ? groups
        : listGroups(request).catch((error) => {
            logError(error)
            return groups
          }),
    ])
    if (version !== listVersion) return
    groups = availableGroups
    for (const thread of response.data) {
      const session = sessions.get(thread.id)
      if (!session) continue
      const previous = session.status
      if (thread.status) session.thread.status = thread.status
      if (session.updateTitle(thread) || session.status !== previous) publish(session)
    }
    const drafts = [...sessions.values()]
      .filter((session) => !session.turns.size && session.historyLoaded)
      .map((session) => session.thread)
    const known = more ? threads : drafts
    threads = [...new Map([...known, ...response.data].map((thread) => [thread.id, thread])).values()]
    cursor = response.nextCursor
    loaded = true
    change.fire()
  }

  async function loadHistory(session) {
    await run(session, async () => {
      if (session.historyLoaded) return
      try {
        await older(session)
      } catch (error) {
        if (!/method not found|unknown method|unsupported/i.test(error.message)) throw error
        const { thread } = await request('thread/read', { threadId: session.thread.id, includeTurns: true })
        session.mergeTurns(thread.turns, { history: true, prepend: true })
      }
      session.historyLoaded = true
      rememberOutcome(session)
    })
  }

  async function older(session) {
    const page = await request(
      'thread/turns/list',
      {
        threadId: session.thread.id,
        cursor: session.cursor,
        limit: 12,
        itemsView: 'full',
      },
      20_000,
    )
    session.mergeTurns(page.data.reverse(), { history: true, prepend: true })
    session.cursor = page.nextCursor
  }

  async function run(session, action) {
    if (session.busy || session.archiving) return false
    session.busy = true
    session.error = undefined
    publish(session)
    try {
      await action()
      return true
    } catch (error) {
      session.error = error.message
      return false
    } finally {
      session.busy = false
      publish(session)
      change.fire()
    }
  }

  function showPanel(session, restoredPanel) {
    if (session.panel) {
      if (restoredPanel) restoredPanel.dispose()
      session.panel.reveal()
      focusTarget(session.editor)
      return
    }
    const previous = closedTabs.indexOf(session.thread.id)
    if (previous !== -1) closedTabs.splice(previous, 1)
    const panel =
      restoredPanel ??
      vscode.window.createWebviewPanel(VIEW, title(session.thread), vscode.ViewColumn.Active, {
        retainContextWhenHidden: true,
      })
    session.panel = panel
    panel.title = title(session.thread)
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'sessions.svg')
    const target = bindWebview(panel, session)
    session.editor = target
    target.focus = !restoredPanel
    if (panel.active) focusSession(session)
    const viewState = panel.onDidChangeViewState(({ webviewPanel }) => {
      if (webviewPanel.active) focusSession(session)
    })
    panel.onDidDispose(() => {
      viewState.dispose()
      target.messages.dispose()
      session.panel = undefined
      session.editor = undefined
      change.fire()
      if (!session.archiving) {
        closedTabs.push(session.thread.id)
        if (closedTabs.length > 30) closedTabs.shift()
      }
    })
    if (!session.historyLoaded) void loadHistory(session)
  }

  function bindWebview(view, session) {
    const target = { view, webview: view.webview, session, ready: false }
    target.messages = target.webview.onDidReceiveMessage(async (message) => {
      if (!message || typeof message !== 'object') return
      if (message.type === 'ready') {
        target.ready = true
        sendBinding(target, target.session)
        return
      }
      if (message.binding !== target.binding) return
      const current = target.session
      if (!current && message.type === 'setupAction') return report(setupStep)
      if (!current && message.type === 'setupHelp') {
        await vscode.env.openExternal(vscode.Uri.parse('https://developers.openai.com/codex/cli/'))
        return
      }
      if (current) focusSession(current)
      if (message.type === 'find' && current) return report(() => findSession())
      if (!current) return
      if (message.type === 'copyReply' && typeof message.turnId === 'string' && typeof message.itemId === 'string') {
        const item = current.turns.get(message.turnId)?.items.get(message.itemId)
        if (item?.type === 'agentMessage' && typeof item.text === 'string')
          return report(() => vscode.env.clipboard.writeText(item.text))
      }
      if (message.type === 'openChatFile' && typeof message.link === 'string') {
        return report(() => openChatFile(current, message.link))
      }
      if (message.type === 'branchReply' && typeof message.turnId === 'string') {
        return report(() => branchReply(current, message.turnId, message.quote))
      }
      if (message.type === 'configure') return report(() => configure(current, 'model'))
      if (message.type === 'permissions') return report(() => configure(current, 'permissionsMenu'))
      if (message.type === 'status') return report(() => showChatStatus(current))
      if (message.type === 'leaveComposer') return report(leaveComposer)
      if (message.type === 'slash') return report(() => showSlashCommands(current, target))
      if (message.type === 'approvePlan') return run(current, () => approvePlan(current, message.text))
      if (message.type === 'pasteImage') {
        let error
        try {
          const image = imageInput(message.url)
          const imageCount = [...current.attachments.values()].filter((item) => item.clipboardImage).length
          if (imageCount >= 4) throw new Error('Up to four pasted images per message. Remove one or send them first.')
          current.attachments.set(randomBytes(12).toString('hex'), { label: 'Pasted image', clipboardImage: image })
          publish(current)
        } catch (cause) {
          error = cause.message
        }
        void target.webview.postMessage({ type: 'pasteResult', binding: message.binding, error })
        return
      }
      if (message.type === 'context') return report(() => addContext(target, current, message.fileOnly === true))
      if (message.type === 'forkHere') return report(() => forkSession(current, message.turnId))
      if (message.type === 'patch') return report(() => showPatch(current, message))
      if (message.type === 'send' && typeof message.text === 'string') {
        const ids = Array.isArray(message.attachments) ? message.attachments : []
        const attachments = ids.map((id) => current.attachments.get(id)).filter(Boolean)
        if (!message.text.trim() && !attachments.length) {
          void target.webview.postMessage({ type: 'sendFailed', requestId: message.requestId, id: current.thread.id })
          return
        }
        const editor = vscode.window.activeTextEditor ?? lastEditor
        const editorContext = automaticContext(current, editor)
        const text = [message.text.trim(), ...new Set([...attachments.map((item) => item.text), editorContext])]
          .filter(Boolean)
          .join('\n\n')
        /** @type {any[]} */
        const input = text ? [{ type: 'text', text, text_elements: [] }] : []
        for (const item of attachments) {
          if (item.image) input.push({ type: 'localImage', path: item.image })
          if (item.clipboardImage) input.push(item.clipboardImage)
        }
        const accepted = await run(current, async () => {
          await sendTurn(current, input)
          current.updateTitle({ preview: message.text })
        })
        if (accepted) for (const id of ids) current.attachments.delete(id)
        void target.webview.postMessage({
          type: accepted ? 'sent' : 'sendFailed',
          requestId: message.requestId,
          id: current.thread.id,
          text: message.text,
        })
      }
      if (message.type === 'stop' && current.activeTurn) {
        await run(current, () => request('turn/interrupt', { threadId: current.thread.id, turnId: current.activeTurn }))
      }
      if (message.type === 'older' && current.cursor) await run(current, () => older(current))
      if (message.type === 'reconnect') {
        if (await run(current, () => request('account/read', { refreshToken: false }))) await loadHistory(current)
      }
      if (message.type === 'answer') await run(current, () => answer(current, message))
      if (message.type === 'removeContext') {
        current.attachments.delete(message.id)
        publish(current)
      }
    })
    attachPanel(view, context, !session)
    return target
  }

  async function approvePlan(session, text) {
    if (session.activeTurn || session.mode !== 'plan' || typeof text !== 'string' || !text.trim()) return
    await sendTurn(
      session,
      [{ type: 'text', text: `Implement the approved plan below.\n\n${text.trim()}`, text_elements: [] }],
      'default',
    )
    session.mode = 'default'
  }

  async function resumeSession(session) {
    if (session.resumed) return
    const response = await request('thread/resume', {
      threadId: session.thread.id,
      excludeTurns: true,
      ...session.approvalSettings,
    })
    session.thread = response.thread
    applyRuntimeDefaults(session, response)
    session.resumed = true
  }

  async function sendTurn(session, input, mode = session.mode) {
    const threadId = session.thread.id
    if (session.activeTurn) {
      await request('turn/steer', { threadId, expectedTurnId: session.activeTurn, input })
      return
    }
    await resumeSession(session)
    const params = { threadId, input, permissions: session.permissionProfile }
    if (mode) {
      params.collaborationMode = {
        mode,
        settings: {
          model: session.model ?? session.defaultModel,
          reasoning_effort: session.effort ?? null,
          developer_instructions: null,
        },
      }
    } else {
      params.model = session.model
      params.effort = session.effort
    }
    const { turn } = await request('turn/start', params)
    if (turn && !session.turns.has(turn.id)) session.receive('turn/started', { turn })
  }

  function applyRuntimeDefaults(session, response) {
    session.defaultModel = response.model
    session.defaultEffort = response.reasoningEffort
    session.defaultPermissionProfile = response.activePermissionProfile?.id
    session.defaultApprovalPolicy ??= response.approvalPolicy
    session.approvalsReviewer = response.approvalsReviewer
  }

  async function configure(session, selection) {
    if (session.activeTurn || session.busy) return
    const choices = [
      { label: 'Mode', id: 'mode', description: session.mode === 'plan' ? 'Plan' : 'Default' },
      { label: 'Model and reasoning', id: 'model', description: session.model ?? session.defaultModel },
      {
        label: 'Permissions',
        id: 'permissions',
        description: session.autoPermissions ? 'Auto' : (session.permissionProfile ?? 'Codex configuration'),
      },
    ]
    const choice =
      selection === 'model'
        ? { id: selection }
        : await vscode.window.showQuickPick(
            selection === 'permissionsMenu' ? choices.filter((item) => item.id !== 'model') : choices,
            { title: selection === 'permissionsMenu' ? 'Mode and permissions' : 'Codex chat options' },
          )
    if (!choice) return
    if (choice.id === 'mode') {
      const { data } = await request('collaborationMode/list', {})
      const modes = data.filter((mode) => ['plan', 'default'].includes(mode.mode))
      const selected = await vscode.window.showQuickPick(
        modes.map((mode) => ({ label: mode.name, mode: mode.mode })),
        { title: 'Codex collaboration mode' },
      )
      if (selected && !session.activeTurn && !session.busy) session.mode = selected.mode
    } else if (choice.id === 'permissions') {
      const { data } = await request('permissionProfile/list', { cwd: session.thread.cwd })
      const profiles = data
        .filter((profile) => profile.allowed)
        .map((profile) => ({ label: profile.id, detail: profile.description, auto: false }))
      if (profiles.some((profile) => profile.label === ':workspace')) {
        profiles.unshift({
          label: 'Auto',
          detail: 'Codex reviews approval requests in the workspace sandbox.',
          auto: true,
        })
      }
      if (!profiles.length) {
        void vscode.window.showInformationMessage('Codex did not return any selectable permission profiles.')
        return
      }
      const profile = await vscode.window.showQuickPick(profiles, { title: 'Permission profile for this chat' })
      if (!profile || session.activeTurn || session.busy) return
      if (profile.auto || session.autoPermissions || session.approvalSettings) {
        await run(session, async () => {
          await resumeSession(session)
          const settings = session.permissionSettings(profile.label, profile.auto)
          await request('thread/settings/update', { threadId: session.thread.id, ...settings })
          session.approvalSettings = settings
          session.approvalsReviewer = settings.approvalsReviewer
          session.permissionProfile = settings.permissions
        })
      } else {
        session.permissionProfile = profile.label
      }
    } else {
      const { data } = await request('model/list', {})
      const selected = await vscode.window.showQuickPick(
        data.map((model) => ({
          label: model.displayName,
          description: model.isDefault ? 'Default' : undefined,
          model,
        })),
        { title: 'Codex model' },
      )
      if (!selected) return
      const efforts = selected.model.supportedReasoningEfforts ?? []
      const reasoning = efforts.length
        ? await vscode.window.showQuickPick(
            efforts.map((effort) => ({
              label: effort.reasoningEffort,
              description: effort.description,
              effort: effort.reasoningEffort,
            })),
            { title: 'Reasoning effort' },
          )
        : undefined
      if (!session.activeTurn && !session.busy) {
        session.model = selected.model.model
        session.modelDisplayName = selected.model.displayName
        session.effort = reasoning?.effort ?? selected.model.defaultReasoningEffort
      }
    }
    publish(session)
  }

  function editorAttachment(editor, includeSelection) {
    const file = editor.document.uri.fsPath
    const selection = editor.selection
    const attachment = { label: vscode.workspace.asRelativePath(editor.document.uri), text: `File: ${file}` }
    if (includeSelection && !selection.isEmpty) {
      const end =
        selection.end.character === 0 && selection.end.line > selection.start.line
          ? selection.end.line
          : selection.end.line + 1
      attachment.label += `:${selection.start.line + 1}-${end}`
      attachment.text += ` (lines ${selection.start.line + 1}–${end})\n${editor.document.getText(selection).slice(0, 30_000)}`
    }
    return attachment
  }

  function automaticContext(session, editor) {
    if (editor?.document.uri.scheme !== 'file') return undefined
    const configuration = vscode.workspace.getConfiguration(ROOT, editor.document.uri)
    const selection = configuration.get('attachSelection', false) && !editor.selection.isEmpty
    if (!selection && !configuration.get('attachOpenFile', false)) return undefined
    const relative = path.relative(session.thread.cwd, editor.document.uri.fsPath)
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) return undefined
    return editorAttachment(editor, selection).text
  }

  async function showSlashCommands(session, target) {
    const options = [
      ['/new', 'Start a new chat', newSession],
      ['/resume', 'Find a saved chat', () => findSession()],
      ['/find', 'Find a message in this chat', () => findInChat(session, target)],
      ['/model', 'Set the model, reasoning, or permissions', () => configure(session)],
      ['/status', 'See chat ID and context usage', () => showChatStatus(session)],
      ['/copy', 'Copy the latest Codex reply', () => copyLatestReply(session)],
      ['/usage', 'See Codex usage and reset times', () => openUsage(session)],
      ['/import', 'Import selected Claude Code chats', importChats],
      ['/mcp', 'Inspect tools and reload MCP servers', () => showMcp(request, session)],
      ['/plugins', 'Browse or manage Codex plugins', () => showPlugins(request, session.thread.cwd)],
      ['/terminal', 'Open Codex in the integrated terminal', () => openTerminal(session.thread.cwd)],
    ]
    if (!session.activeTurn)
      options.push(['/review', 'Review a change without editing files', () => reviewChanges(session)])
    if (!session.activeTurn && session.turns.size) {
      options.push(['/fork', 'Branch the current chat into a new tab', () => forkSession(session)])
    }
    if (!session.activeTurn && session.resumed && session.turns.size) {
      options.push([
        '/compact',
        'Compact this conversation',
        () => run(session, () => request('thread/compact/start', { threadId: session.thread.id })),
      ])
    }
    const selected = await vscode.window.showQuickPick(
      options.map(([label, description, action]) => ({ label, description, action })),
      { title: 'Codex chat commands', matchOnDescription: true },
    )
    if (selected) await selected.action()
  }

  async function findInChat(session, target) {
    if (session.busy) return
    const occurrence = await pickOccurrence(request, session.thread.id)
    if (!occurrence || target.session !== session) return
    if (!session.historyLoaded) await loadHistory(session)
    const loaded = await run(session, async () => {
      while (session.cursor && !session.turns.get(occurrence.turnId)?.items.has(occurrence.itemId)) await older(session)
    })
    if (!loaded || target.session !== session) return
    if (!session.turns.get(occurrence.turnId)?.items.has(occurrence.itemId)) {
      void vscode.window.showInformationMessage('The matching message is no longer available.')
      return
    }
    target.reveal = { turnId: occurrence.turnId, itemId: occurrence.itemId }
    publish(session)
  }

  async function reviewChanges(session) {
    const picked = await vscode.window.showQuickPick(
      [
        { label: 'Review uncommitted changes', type: 'uncommittedChanges' },
        { label: 'Review changes against a branch', type: 'baseBranch' },
        { label: 'Review a specific commit', type: 'commit' },
        { label: 'Review with custom instructions', type: 'custom' },
      ],
      { title: 'Codex review' },
    )
    if (!picked) return
    let target = { type: picked.type }
    if (picked.type !== 'uncommittedChanges') {
      const prompt = { baseBranch: 'Base branch', commit: 'Commit SHA', custom: 'Review instructions' }[picked.type]
      const value = (await vscode.window.showInputBox({ title: picked.label, prompt }))?.trim()
      if (!value) return
      const field = { baseBranch: 'branch', commit: 'sha', custom: 'instructions' }[picked.type]
      target = { ...target, [field]: value }
    }
    if (session.activeTurn) return
    await run(session, async () => {
      await resumeSession(session)
      const { turn } = await request('review/start', { threadId: session.thread.id, target, delivery: 'inline' })
      if (turn && !session.turns.has(turn.id)) session.receive('turn/started', { turn })
    })
  }

  function openTerminal(cwd = defaultCwd()) {
    const terminal = vscode.window.createTerminal({ name: 'Altivola Codex', cwd, shellPath: executable() })
    terminal.show()
  }

  function focusTarget(target) {
    if (!target) return
    if (target.ready) void target.webview.postMessage({ type: 'focus', binding: target.binding })
    else target.focus = true
  }

  async function leaveComposer() {
    if (lastEditor && !lastEditor.document.isClosed) {
      await vscode.window.showTextDocument(lastEditor.document, {
        viewColumn: lastEditor.viewColumn,
        preserveFocus: false,
        selection: lastEditor.selection,
      })
    } else await vscode.commands.executeCommand('workbench.action.focusActiveEditorGroup')
  }

  async function toggleChatFocus() {
    if (vscode.workspace.getConfiguration(ROOT).get('useTerminal', false)) {
      openTerminal()
      return
    }
    const target = lastChat?.panel?.active ? lastChat.editor : undefined
    if (target?.ready) {
      void target.webview.postMessage({ type: 'toggleFocus', binding: target.binding })
      return
    }
    await focusChat()
  }

  async function focusChat() {
    if (!lastChat?.panel) return newSession()
    lastChat.panel.reveal()
    focusTarget(lastChat.editor)
    return lastChat
  }

  async function addContext(target, session, fileOnly) {
    const editor = vscode.window.activeTextEditor ?? lastEditor
    const choices = [
      { label: 'Workspace file', kind: 'file' },
      { label: 'Image from disk', kind: 'image' },
    ]
    if (editor?.document.uri.scheme === 'file')
      choices.unshift({ label: editor.selection.isEmpty ? 'Active file' : 'Editor selection', kind: 'editor' })
    const choice = fileOnly
      ? { kind: 'file' }
      : await vscode.window.showQuickPick(choices, { title: 'Add context to Codex' })
    if (!choice) return
    let attachment
    if (choice.kind === 'editor') {
      attachment = editorAttachment(editor, true)
    } else if (choice.kind === 'image') {
      const picked = await vscode.window.showOpenDialog({
        canSelectMany: false,
        filters: { Images: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
      })
      if (picked?.[0]?.scheme === 'file')
        attachment = { label: path.basename(picked[0].fsPath), image: picked[0].fsPath }
    } else {
      const file = await pickWorkspaceFile(session.thread.cwd)
      if (file) attachment = { label: path.relative(session.thread.cwd, file), text: `File: ${file}` }
    }
    if (attachment && target.session === session) {
      session.attachments.set(randomBytes(12).toString('hex'), attachment)
      publish(session)
    }
  }

  function pickWorkspaceFile(cwd) {
    /** @type {vscode.QuickPick<any>} */
    const pick = vscode.window.createQuickPick()
    pick.title = 'Reference a workspace file'
    pick.placeholder = 'Search filenames in this chat’s working directory'
    const cancellationToken = randomBytes(12).toString('hex')
    let version = 0
    let timer
    return new Promise((resolve) => {
      let selected
      pick.onDidChangeValue((query) => {
        const requestVersion = ++version
        clearTimeout(timer)
        pick.items = []
        pick.busy = Boolean(query.trim())
        if (!pick.busy) return
        timer = setTimeout(async () => {
          try {
            const { files } = await request('fuzzyFileSearch', { query, roots: [cwd], cancellationToken })
            if (version !== requestVersion) return
            pick.items = files
              .filter((file) => file.match_type === 'file')
              .slice(0, 100)
              .map((file) => ({
                label: file.path,
                file: path.resolve(file.root, file.path),
              }))
          } catch (error) {
            if (version === requestVersion) {
              pick.placeholder = error.message
              logError(error)
            }
          } finally {
            if (version === requestVersion) pick.busy = false
          }
        }, 130)
      })
      pick.onDidAccept(() => {
        selected = pick.selectedItems[0]?.file
        if (selected) pick.hide()
      })
      pick.onDidHide(() => {
        ++version
        clearTimeout(timer)
        pick.dispose()
        resolve(selected)
      })
      pick.show()
    })
  }

  async function showPatch(session, { turnId, itemId }) {
    const item = session.turns.get(turnId)?.items.get(itemId)
    if (item?.type !== 'fileChange' || !item.text) return
    const changes = item.changes ?? []
    let change = changes[0]
    if (changes.length > 1) {
      const picked = await vscode.window.showQuickPick(
        changes.map((file) => ({ label: file.path, file })),
        { title: 'Review changed file' },
      )
      if (!picked) return
      change = picked.file
    }
    const sides = change && patchSides(change.diff)
    if (sides) {
      const filename = path.basename(change.path)
      const before = patchDocument(filename, sides.before)
      const after = patchDocument(filename, sides.after)
      try {
        await vscode.commands.executeCommand('vscode.diff', before, after, `${filename} (Codex patch preview)`, {
          viewColumn: vscode.ViewColumn.Beside,
          preview: true,
        })
      } finally {
        patches.delete(before.toString())
        patches.delete(after.toString())
      }
      return
    }
    const uri = patchDocument('Codex changes.diff', change?.diff || item.text)
    try {
      const document = await vscode.workspace.openTextDocument(uri)
      await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: true })
    } finally {
      patches.delete(uri.toString())
    }
  }

  function patchDocument(filename, content) {
    const uri = vscode.Uri.from({
      scheme: 'altivola-codex-diff',
      path: `/${filename}`,
      query: randomBytes(12).toString('hex'),
    })
    patches.set(uri.toString(), content)
    return uri
  }

  function answer(session, message) {
    const key = String(message.id)
    const approval = session.approvals.get(key)
    if (!approval || !server || server.closed) return
    if (approval.kind === 'permissions') {
      const permissions =
        message.accept === true
          ? Object.fromEntries(Object.entries(approval.permissions).filter(([, value]) => value != null))
          : {}
      server.respond(approval.id, { permissions, scope: 'turn' })
    } else if (approval.kind === 'questions') {
      const answers = {}
      for (const question of approval.questions) {
        const value = Object.hasOwn(message.answers ?? {}, question.id) ? message.answers[question.id] : undefined
        if (typeof value === 'string' && value.trim())
          Object.defineProperty(answers, question.id, {
            value: { answers: [value.trim()] },
            enumerable: true,
          })
      }
      server.respond(approval.id, { answers })
    } else {
      server.respond(approval.id, { decision: message.accept === true ? 'accept' : 'decline' })
    }
    session.approvals.delete(key)
  }

  async function getSession(id) {
    if (!sessions.has(id)) {
      const { thread } = await request('thread/read', { threadId: id })
      if (!thread?.id) throw new Error('This saved chat is unavailable.')
      if (!sessions.has(id)) sessions.set(id, new Session(thread))
    }
    return sessions.get(id)
  }

  async function openSession(id, restoredPanel) {
    try {
      showPanel(await getSession(id), restoredPanel)
    } catch (error) {
      restoredPanel?.dispose()
      throw error
    }
  }

  async function newSession() {
    if (await checkSetup()) return createSession()
    if (setupTarget) {
      setupTarget.view.reveal()
      return
    }
    const panel = vscode.window.createWebviewPanel(
      `${ROOT}.getStarted`,
      'Get started with Codex',
      vscode.ViewColumn.Active,
      {
        retainContextWhenHidden: true,
      },
    )
    const target = bindWebview(panel, undefined)
    setupTarget = target
    panel.onDidDispose(() => {
      target.messages.dispose()
      if (setupTarget === target) setupTarget = undefined
    })
  }

  async function createSession() {
    const editor = vscode.window.activeTextEditor ?? lastEditor
    const cwd = (editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath) ?? defaultCwd()
    const response = await request('thread/start', { cwd })
    const { thread } = response
    const session = new Session(thread)
    session.resumed = true
    applyRuntimeDefaults(session, response)
    session.historyLoaded = true
    sessions.set(thread.id, session)
    threads.unshift(thread)
    change.fire()
    showPanel(session)
    return session
  }

  function searchHistory(archived, selectForDeletion = false) {
    return pickHistory(
      async (query, cursor, isArchived) => {
        const params = { ...THREAD_FILTER, limit: 50, archived: isArchived, cursor }
        if (query) {
          try {
            return await request('thread/search', { ...params, searchTerm: query })
          } catch (error) {
            if (!/unknown variant|unknown method|method not found|unsupported/i.test(error.message)) throw error
          }
        }
        return request('thread/list', { ...params, searchTerm: query || undefined })
      },
      () => threads.map((thread) => sessions.get(thread.id)?.thread ?? thread),
      archived,
      selectForDeletion,
    )
  }

  async function findSession(archived = false) {
    const picked = await searchHistory(archived)
    if (!picked) return
    if (picked.deleteItems) return deleteChats(picked.deleteItems)
    const { id } = picked
    if (picked.archived) {
      await request('thread/unarchive', { threadId: id })
      await refresh()
    }
    await openSession(id)
  }

  async function reopenClosedTab() {
    const id = closedTabs.at(-1)
    if (id) await openSession(id)
    else void vscode.window.showInformationMessage('No recently closed Codex chat tabs.')
  }

  function openUsage(session = lastChat) {
    return showUsage(
      request,
      (snapshot) => {
        usageRevision++
        limits = snapshot
        usageReady = true
        publishAccount()
      },
      context.extensionUri,
      session?.thread.id,
    )
  }

  async function copyLatestReply(session) {
    const reply = [...session.turns.values()]
      .flatMap((turn) => [...turn.items.values()])
      .findLast((item) => item.type === 'agentMessage' && item.text)
    if (reply) await vscode.env.clipboard.writeText(reply.text)
    else void vscode.window.showInformationMessage('This chat has no Codex reply to copy.')
  }

  async function showChatStatus(session) {
    /** @type {{ label: string, description?: string, copy?: string }[]} */
    const rows = [{ label: 'Chat ID', description: session.thread.id, copy: session.thread.id }]
    const usage = session.tokenUsage
    if (usage) {
      rows.push({ label: 'Last request input', description: usage.last.inputTokens.toLocaleString() })
      rows.push({ label: 'Total tokens recorded', description: usage.total.totalTokens.toLocaleString() })
      if (usage.modelContextWindow)
        rows.push({ label: 'Context window', description: usage.modelContextWindow.toLocaleString() })
    } else rows.push({ label: 'Context usage will appear after a token update' })
    const selected = await vscode.window.showQuickPick(rows, { title: 'Codex chat status' })
    if (selected?.copy) await vscode.env.clipboard.writeText(selected.copy)
  }

  async function importChats() {
    if (importing) return
    importing = true
    try {
      const rpc = connect()
      await rpc.ready
      if (await importClaudeChats(rpc, defaultCwd())) await refresh()
    } finally {
      importing = false
    }
  }

  function forgetSession(id) {
    if (outcomes.delete(id))
      void context.workspaceState.update('sessionOutcomes', [...outcomes]).then(undefined, logError)
    const session = sessions.get(id)
    if (session) {
      session.archiving = true
      session.panel?.dispose()
      clearTimeout(session.publishTimer)
    }
    if (lastChat === session) lastChat = undefined
    const closed = closedTabs.indexOf(id)
    if (closed !== -1) closedTabs.splice(closed, 1)
    sessions.delete(id)
    threads = threads.filter((thread) => thread.id !== id)
    markUnread(id, false)
    change.fire()
  }

  async function deleteChats(items) {
    const selected = [
      ...new Map(
        items.filter((item) => item?.id && typeof item.label === 'string').map((item) => [item.id, item]),
      ).values(),
    ]
    if (!selected.length) return
    const message =
      selected.length === 1 ? 'Permanently delete this chat?' : `Permanently delete ${selected.length} chats?`
    const names = selected
      .slice(0, 12)
      .map((item) => item.label)
      .join('\n')
    const more = selected.length > 12 ? `\n…and ${selected.length - 12} more` : ''
    const confirm = await vscode.window.showWarningMessage(
      message,
      {
        modal: true,
        detail: `${names}${more}\n\nThis also deletes subagent chats spawned by these sessions. This cannot be undone.`,
      },
      'Delete',
    )
    if (confirm !== 'Delete') return

    const failed = []
    let deleted = 0
    for (const item of selected) {
      const session = sessions.get(item.id)
      try {
        if (session?.archiving || session?.busy || session?.activeTurn || session?.approvals.size) {
          throw new Error('The chat is still running.')
        }
        if (session) session.archiving = true
        await request('thread/delete', { threadId: item.id })
        forgetSession(item.id)
        deleted++
      } catch (error) {
        if (session && sessions.get(item.id) === session) session.archiving = false
        failed.push(`${item.label}: ${error.message}`)
      }
    }
    void refresh().catch(logError)
    if (failed.length) {
      for (const error of failed) output.appendLine(error)
      void vscode.window.showWarningMessage(`Deleted ${deleted} of ${selected.length} chats. ${failed[0]}`)
    } else {
      void vscode.window.showInformationMessage(deleted === 1 ? 'Deleted 1 chat.' : `Deleted ${deleted} chats.`)
    }
  }

  async function deleteFromView(item, selection) {
    const candidates = selection?.length ? selection : item ? [item] : view.selection
    const items = candidates.filter((entry) => entry.contextValue === 'codexSession')
    if (items.length) return deleteChats(items)
    const picked = await searchHistory(false, true)
    if (picked?.deleteItems) return deleteChats(picked.deleteItems)
  }

  async function manageSession(action, item) {
    if (!item?.id) return
    const session = await getSession(item.id)
    if (action === 'rename') {
      const name = (
        await vscode.window.showInputBox({ title: 'Rename Codex chat', value: title(session.thread) })
      )?.trim()
      if (!name) return
      await request('thread/name/set', { threadId: item.id, name })
      session.thread.name = name
      publish(session)
      change.fire()
      return
    }
    if (action === 'fork') return forkSession(session)
    if (session.busy || session.activeTurn || session.approvals.size)
      throw new Error('Wait for this chat to finish before archiving it.')
    session.archiving = true
    try {
      await request('thread/archive', { threadId: item.id })
      session.panel?.dispose()
      sessions.delete(item.id)
      markUnread(item.id, false)
      threads = threads.filter((thread) => thread.id !== item.id)
      change.fire()
      await refresh()
    } finally {
      session.archiving = false
    }
  }

  async function newChatWindow() {
    if (await newSession()) await vscode.commands.executeCommand('workbench.action.moveEditorToNewWindow')
  }

  async function openChatFile(session, link) {
    const match = /^(\.{0,2}\/[^?#]+?)(?::(\d+)(?::(\d+))?)?$/.exec(link)
    if (!match) return
    const [, pathname, row, column] = match
    const absolute = path.resolve(session.thread.cwd, decodeURI(pathname))
    const relative = path.relative(session.thread.cwd, absolute)
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) return
    const document = await vscode.workspace.openTextDocument(vscode.Uri.file(absolute))
    const options = { preview: true, viewColumn: vscode.ViewColumn.Beside }
    if (row) {
      const caret = document.validatePosition(
        new vscode.Position(Math.max(0, Number(row) - 1), Math.max(0, Number(column ?? 1) - 1)),
      )
      options.selection = new vscode.Range(caret, caret)
    }
    await vscode.window.showTextDocument(document, options)
  }

  async function branchReply(session, turnId, quote) {
    const turns = [...session.turns.values()]
    const index = turns.findIndex((turn) => turn.id === turnId)
    if (index === -1 || turns[index].status !== 'completed') return
    await forkSession(session, turns[index + 1]?.id, typeof quote === 'string' ? quote.slice(0, 12_000) : '')
  }

  async function attachEditorToChat() {
    const editor = vscode.window.activeTextEditor
    if (editor?.document.uri.scheme !== 'file') return
    const attachment = editorAttachment(editor, true)
    const current = await focusChat()
    if (!current) return
    current.attachments.set(randomBytes(12).toString('hex'), attachment)
    publish(current)
  }

  async function forkSession(session, beforeTurnId, quote) {
    if (beforeTurnId && !session.turns.has(beforeTurnId)) return
    const response = await request('thread/fork', {
      threadId: session.thread.id,
      beforeTurnId,
      excludeTurns: true,
      deferGoalContinuation: true,
    })
    const { thread } = response
    const fork = new Session(thread)
    fork.resumed = true
    applyRuntimeDefaults(fork, response)
    fork.quote = quote
    sessions.set(thread.id, fork)
    threads.unshift(thread)
    change.fire()
    showPanel(fork)
  }

  async function report(action) {
    try {
      await action()
    } catch (error) {
      logError(error)
      void vscode.window.showErrorMessage(`Codex for VS Code: ${error.message}`)
    }
  }

  async function changeGroups(action, item, selection) {
    try {
      await manageGroups(request, action, item, selection)
    } finally {
      await refresh()
    }
  }

  async function filterSessions() {
    const selected = await pickSessionFilters(filters)
    if (!selected) return
    filters = selected
    await context.workspaceState.update('sessionFilters', filters)
    view.message = filters.length ? `Session filters: ${filters.length} selected` : undefined
    change.fire()
  }

  const view = vscode.window.createTreeView(`${ROOT}.sessions`, {
    canSelectMany: true,
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      async getChildren(parent) {
        if (!loaded) {
          try {
            await refresh()
          } catch (error) {
            logError(error)
            const missing = error instanceof MissingCodexError
            return [
              {
                label: missing ? 'Set up Codex' : 'Reconnect to Codex',
                iconPath: new vscode.ThemeIcon(missing ? 'tools' : 'debug-disconnect'),
                command: missing
                  ? { command: `${ROOT}.setup`, title: 'Set up Codex' }
                  : { command: `${ROOT}.refresh`, title: 'Reconnect' },
                tooltip: error.message,
              },
            ]
          }
        }
        return sessionItems(
          {
            threads,
            sessions,
            groups,
            filters,
            unread,
            outcomes,
            lastId: lastChat?.thread.id,
            cursor,
            root: ROOT,
          },
          parent,
        )
      },
      getTreeItem: (/** @type {vscode.TreeItem} */ item) => item,
    },
  })
  view.message = filters.length ? `Session filters: ${filters.length} selected` : undefined
  context.subscriptions.push(
    output,
    change,
    view,
    status,
    usageBar,
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      if (editor) lastEditor = editor
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration(`${ROOT}.useCtrlEnterToSend`)) sessions.forEach(publish)
      if (event.affectsConfiguration(`${ROOT}.executable`) && setupTarget && setup.state !== 'ready') {
        void report(continueSetup)
      }
    }),
    vscode.extensions.onDidChange(() => {
      if (setupTarget && (setup.state === 'install' || setup.state === 'reload')) void report(continueSetup)
    }),
    vscode.workspace.registerTextDocumentContentProvider('altivola-codex-diff', {
      provideTextDocumentContent: (uri) => patches.get(uri.toString()) ?? '',
    }),
    vscode.window.registerWebviewViewProvider(`${ROOT}.accountUsage`, {
      async resolveWebviewView(view) {
        accountView = view
        view.onDidDispose(() => {
          if (accountView === view) accountView = undefined
        })
        publishAccount()
        try {
          const wasConnected = server && !server.closed
          const rpc = connect()
          await rpc.ready
          if (wasConnected) await refreshUsage(rpc)
        } catch (error) {
          logError(error)
          usageReady = true
          publishAccount()
        }
      },
    }),
    {
      dispose() {
        clearTimeout(refreshTimer)
        const rpc = server
        server = undefined
        rpc?.close()
      },
    },
    vscode.commands.registerCommand(`${ROOT}.new`, () => report(() => newSession())),
    vscode.commands.registerCommand(`${ROOT}.setup`, () => report(newSession)),
    vscode.commands.registerCommand(`${ROOT}.newWindow`, () => report(newChatWindow)),
    vscode.commands.registerCommand(`${ROOT}.attachSelection`, () => report(attachEditorToChat)),
    vscode.commands.registerCommand(`${ROOT}.focus`, () =>
      report(() => {
        if (vscode.workspace.getConfiguration(ROOT).get('useTerminal', false)) openTerminal()
        else return focusChat()
      }),
    ),
    vscode.commands.registerCommand(`${ROOT}.toggleFocus`, () => report(toggleChatFocus)),
    vscode.commands.registerCommand(`${ROOT}.terminal`, () => report(() => openTerminal())),
    vscode.commands.registerCommand(`${ROOT}.usage`, () => report(openUsage)),
    vscode.commands.registerCommand(`${ROOT}.reopen`, () => report(reopenClosedTab)),
    vscode.commands.registerCommand(`${ROOT}.importClaudeChats`, () => report(importChats)),
    vscode.commands.registerCommand(`${ROOT}.plugins`, () => report(() => showPlugins(request, defaultCwd()))),
    vscode.commands.registerCommand(`${ROOT}.newSidebar`, () => report(newSession)),
    vscode.commands.registerCommand(`${ROOT}.find`, () => report(() => findSession())),
    vscode.commands.registerCommand(`${ROOT}.findSidebar`, () => report(() => findSession())),
    vscode.commands.registerCommand(`${ROOT}.deleteChats`, (item, selection) =>
      report(() => deleteFromView(item, selection)),
    ),
    vscode.commands.registerCommand(`${ROOT}.filterSessions`, () => report(filterSessions)),
    vscode.commands.registerCommand(`${ROOT}.markUnread`, (item) => {
      if (item?.id) markUnread(item.id, !unread.has(item.id))
    }),
    ...['move', 'rename', 'remove'].map((action) =>
      vscode.commands.registerCommand(`${ROOT}.group.${action}`, (item, selection) =>
        report(() => changeGroups(action, item, selection)),
      ),
    ),
    vscode.commands.registerCommand(`${ROOT}.archived`, () => report(() => findSession(true))),
    vscode.commands.registerCommand(`${ROOT}.openSidebar`, (item) => report(() => openSession(item.id))),
    ...['rename', 'fork', 'archive'].map((action) =>
      vscode.commands.registerCommand(`${ROOT}.${action}`, (item) => report(() => manageSession(action, item))),
    ),
    vscode.commands.registerCommand(`${ROOT}.open`, (id) => report(() => openSession(id))),
    vscode.commands.registerCommand(`${ROOT}.refresh`, () => report(() => refresh())),
    vscode.commands.registerCommand(`${ROOT}.more`, () => report(() => refresh(true))),
    vscode.window.registerWebviewPanelSerializer(VIEW, {
      async deserializeWebviewPanel(panel, /** @type {any} */ state) {
        if (typeof state?.id !== 'string') return panel.dispose()
        await report(() => openSession(state.id, panel))
      },
    }),
  )
}

module.exports = { activate }
