const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { AppServer } = require('./rpc');
const { Session, title } = require('./session');

const VIEW = 'codexForVscode.chat';
const ROOT = 'codexForVscode';

function executable() {
  const configured = vscode.workspace.getConfiguration(ROOT).get('executable', '').trim();
  if (configured) {
    if (!path.isAbsolute(configured)) throw new Error('Set the Codex executable to an absolute path.');
    return configured;
  }

  const name = process.platform === 'win32' ? 'codex.exe' : 'codex';
  const target = `${process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.platform}-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}`;
  const official = vscode.extensions.getExtension('openai.chatgpt');
  const candidates = (process.env.PATH ?? '').split(path.delimiter).filter(path.isAbsolute)
    .map(directory => path.join(directory, name));
  if (official) candidates.push(path.join(official.extensionPath, 'bin', target, name));
  for (const candidate of candidates) {
    try {
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // Try the next installation.
    }
  }
  throw new Error('Install the Codex CLI or set Codex for VS Code: Executable in Settings.');
}

function defaultCwd() {
  const editor = vscode.window.activeTextEditor;
  const folders = vscode.workspace.workspaceFolders ?? [];
  const active = editor && vscode.workspace.getWorkspaceFolder(editor.document.uri);
  return active?.uri.fsPath ?? folders[0]?.uri.fsPath ?? os.homedir();
}

function attachPanel(panel, context) {
  const media = vscode.Uri.joinPath(context.extensionUri, 'media');
  panel.webview.options = { enableScripts: true, localResourceRoots: [media] };
  const url = name => panel.webview.asWebviewUri(vscode.Uri.joinPath(media, name));
  const source = panel.webview.cspSource;
  const nonce = randomBytes(16).toString('base64');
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
<header class="session-header">
  <div class="identity">
    <span class="mark" aria-hidden="true">&gt;_</span>
    <div class="workspace"><h1 id="title">New session</h1><span id="directory"></span></div>
  </div>
  <span id="status" role="status">Connecting</span>
</header>
<main id="timeline" aria-label="Conversation">
  <div class="conversation">
    <button type="button" id="older" hidden>Load earlier turns</button>
    <p id="empty" hidden>What are we working on?</p>
    <div id="turns"></div>
    <div id="requests"></div>
  </div>
</main>
<footer>
  <div class="bottom">
    <div id="error" role="alert" hidden></div>
    <form id="composer">
      <label class="sr-only" for="prompt">Message Codex</label>
      <textarea id="prompt" rows="2" placeholder="Message Codex"></textarea>
      <div class="actions">
        <span id="hint">Enter to send · Shift+Enter for a new line</span>
        <button type="button" id="reconnect" hidden>Reconnect</button>
        <button type="button" id="stop" hidden>Stop</button>
        <button type="submit" id="send" disabled>Send</button>
      </div>
    </form>
  </div>
</footer>
<script nonce="${nonce}" src="${url('chat.js')}"></script>
</body>
</html>`;
}

function activate(context) {
  const output = vscode.window.createOutputChannel('Codex for VS Code');
  const change = new vscode.EventEmitter();
  const sessions = new Map();
  let server;
  let threads = [];
  let cursor;
  let loaded = false;
  let listVersion = 0;
  let refreshTimer;

  function publish(session) {
    if (!session.panel || session.publishTimer) return;
    session.publishTimer = setTimeout(() => {
      session.publishTimer = undefined;
      if (!session.panel) return;
      session.panel.title = title(session.thread);
      void session.panel.webview.postMessage({ type: 'snapshot', ...session.snapshot(), connected: Boolean(server && !server.closed) });
    }, 35);
  }

  function connect() {
    if (server && !server.closed) return server;
    const rpc = new AppServer(executable(), { cwd: os.homedir() });
    server = rpc;
    rpc.on('diagnostic', chunk => output.append(chunk));
    rpc.on('disconnected', error => {
      output.appendLine(error.message);
      if (server !== rpc) return;
      server = undefined;
      for (const session of sessions.values()) {
        session.resumed = false;
        session.activeTurn = undefined;
        session.historyLoaded = false;
        session.cursor = undefined;
        session.approvals.clear();
        session.error = error.message;
        publish(session);
      }
      change.fire();
    });
    rpc.on('serverRequest', message => {
      const session = sessions.get(message.params?.threadId);
      const methods = {
        'item/commandExecution/requestApproval': 'command',
        'item/fileChange/requestApproval': 'patch',
        'item/permissions/requestApproval': 'permissions',
        'item/tool/requestUserInput': 'questions',
      };
      const kind = methods[message.method];
      if (!session || !kind) {
        if (message.method === 'mcpServer/elicitation/request') {
          rpc.respond(message.id, { action: 'decline', content: null, _meta: null });
        } else {
          rpc.reject(message.id, 'This request is unavailable in Codex for VS Code.');
        }
        return;
      }
      const { turnId, itemId, reason, command, cwd, grantRoot, permissions, questions, networkApprovalContext } = message.params;
      const item = session.turns.get(turnId)?.items.get(itemId);
      const label = { command: 'Run a command', patch: 'Apply file changes', permissions: 'Grant permissions for this turn', questions: 'Codex has a question' };
      const details = kind === 'permissions' ? JSON.stringify(permissions, null, 2)
        : [command ?? item?.label, cwd ?? grantRoot, networkApprovalContext?.host, item?.type === 'fileChange' ? item.text : null].filter(Boolean).join('\n');
      session.approvals.set(String(message.id), { id: message.id, turnId, kind, label: label[kind], reason, details, permissions, questions });
      publish(session);
      change.fire();
      if (!session.panel) void vscode.window.showInformationMessage(`Codex needs input in ${title(session.thread)}.`, 'Open Session')
        .then(choice => { if (choice) return openSession(session.thread.id); });
    });
    rpc.on('notification', ({ method, params }) => {
      const session = sessions.get(params?.threadId ?? params?.thread?.id);
      if (method === 'thread/name/updated' && session) {
        session.thread.name = params.threadName;
        publish(session);
        change.fire();
      }
      if (session?.receive(method, params)) publish(session);
      if (method === 'turn/started' || method === 'turn/completed' || method === 'serverRequest/resolved') change.fire();
      if (method === 'turn/completed' || method === 'thread/name/updated') {
        clearTimeout(refreshTimer);
        refreshTimer = setTimeout(() => void refresh().catch(logError), 250);
      }
    });
    return rpc;
  }

  async function request(method, params, timeout) {
    const rpc = connect();
    try {
      await rpc.ready;
    } catch (error) {
      rpc.close(error);
      throw error;
    }
    return rpc.request(method, params, timeout);
  }

  function logError(error) {
    output.appendLine(error.message);
  }

  async function refresh(more = false) {
    const version = ++listVersion;
    const response = await request('thread/list', {
      limit: 50, cursor: more ? cursor : undefined, sortKey: 'updated_at',
      sourceKinds: ['cli', 'vscode', 'appServer'], currentAccountOnly: true,
    });
    if (version !== listVersion) return;
    const drafts = [...sessions.values()].filter(session => !session.turns.size && session.historyLoaded).map(session => session.thread);
    const known = more ? threads : drafts;
    threads = [...new Map([...known, ...response.data].map(thread => [thread.id, thread])).values()];
    cursor = response.nextCursor;
    loaded = true;
    change.fire();
  }

  async function loadHistory(session) {
    await run(session, async () => {
      if (session.historyLoaded) return;
      try {
        await older(session);
      } catch (error) {
        if (!/method not found|unknown method|unsupported/i.test(error.message)) throw error;
        const { thread } = await request('thread/read', { threadId: session.thread.id, includeTurns: true });
        session.mergeTurns(thread.turns, { history: true, prepend: true });
      }
      session.historyLoaded = true;
    });
  }

  async function older(session) {
    const page = await request('thread/turns/list', {
      threadId: session.thread.id, cursor: session.cursor, limit: 12, itemsView: 'full',
    }, 20_000);
    session.mergeTurns(page.data.reverse(), { history: true, prepend: true });
    session.cursor = page.nextCursor;
  }

  async function run(session, action) {
    if (session.busy) return false;
    session.busy = true;
    session.error = undefined;
    publish(session);
    try {
      await action();
      return true;
    } catch (error) {
      session.error = error.message;
      return false;
    } finally {
      session.busy = false;
      publish(session);
      change.fire();
    }
  }

  function showPanel(session, restoredPanel) {
    if (session.panel) {
      if (restoredPanel) restoredPanel.dispose();
      session.panel.reveal();
      return;
    }
    const panel = restoredPanel ?? vscode.window.createWebviewPanel(VIEW, title(session.thread), vscode.ViewColumn.Active, {
      retainContextWhenHidden: true,
    });
    session.panel = panel;
    panel.title = title(session.thread);
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'sessions.svg');
    attachPanel(panel, context);
    const messages = panel.webview.onDidReceiveMessage(async message => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'ready') {
        void panel.webview.postMessage({ type: 'thread', id: session.thread.id });
        publish(session);
      }
      if (message.type === 'send' && typeof message.text === 'string' && message.text.trim()) {
        const input = [{ type: 'text', text: message.text.trim(), text_elements: [] }];
        const accepted = await run(session, async () => {
          if (session.activeTurn) {
            await request('turn/steer', { threadId: session.thread.id, expectedTurnId: session.activeTurn, input });
            return;
          }
          if (!session.resumed) {
            const { thread } = await request('thread/resume', { threadId: session.thread.id, excludeTurns: true });
            session.thread = thread;
            session.resumed = true;
          }
          await request('turn/start', { threadId: session.thread.id, input });
        });
        if (accepted) void panel.webview.postMessage({ type: 'sent', text: message.text });
        else void panel.webview.postMessage({ type: 'sendFailed' });
      }
      if (message.type === 'stop' && session.activeTurn) {
        await run(session, () => request('turn/interrupt', { threadId: session.thread.id, turnId: session.activeTurn }));
      }
      if (message.type === 'older' && session.cursor) await run(session, () => older(session));
      if (message.type === 'reconnect') {
        if (await run(session, () => request('account/read', { refreshToken: false }))) await loadHistory(session);
      }
      if (message.type === 'answer') await run(session, () => answer(session, message));
    });
    panel.onDidDispose(() => {
      messages.dispose();
      session.panel = undefined;
    });
    if (!session.historyLoaded) void loadHistory(session);
  }

  function answer(session, message) {
    const key = String(message.id);
    const approval = session.approvals.get(key);
    if (!approval || !server || server.closed) return;
    if (approval.kind === 'permissions') {
      const permissions = message.accept === true ? Object.fromEntries(Object.entries(approval.permissions).filter(([, value]) => value != null)) : {};
      server.respond(approval.id, { permissions, scope: 'turn' });
    } else if (approval.kind === 'questions') {
      const answers = {};
      for (const question of approval.questions) {
        const value = Object.hasOwn(message.answers ?? {}, question.id) ? message.answers[question.id] : undefined;
        if (typeof value === 'string' && value.trim()) Object.defineProperty(answers, question.id, {
          value: { answers: [value.trim()] }, enumerable: true,
        });
      }
      server.respond(approval.id, { answers });
    } else {
      server.respond(approval.id, { decision: message.accept === true ? 'accept' : 'decline' });
    }
    session.approvals.delete(key);
  }

  async function openSession(id, restoredPanel) {
    try {
      if (!sessions.has(id)) {
        const { thread } = await request('thread/read', { threadId: id });
        if (!sessions.has(id)) sessions.set(id, new Session(thread));
      }
      showPanel(sessions.get(id), restoredPanel);
    } catch (error) {
      restoredPanel?.dispose();
      throw error;
    }
  }

  async function newSession() {
    const { thread } = await request('thread/start', { cwd: defaultCwd() });
    const session = new Session(thread);
    session.resumed = true;
    session.historyLoaded = true;
    sessions.set(thread.id, session);
    threads.unshift(thread);
    change.fire();
    showPanel(session);
  }

  async function report(action) {
    try {
      await action();
    } catch (error) {
      logError(error);
      void vscode.window.showErrorMessage(`Codex for VS Code: ${error.message}`);
    }
  }

  const view = vscode.window.createTreeView(`${ROOT}.sessions`, {
    treeDataProvider: {
      onDidChangeTreeData: change.event,
      async getChildren() {
        if (!loaded) {
          try {
            await refresh();
          } catch (error) {
            logError(error);
            return [{ label: 'Reconnect to Codex', iconPath: new vscode.ThemeIcon('debug-disconnect'),
              command: { command: `${ROOT}.refresh`, title: 'Reconnect' }, tooltip: error.message }];
          }
        }
        const items = threads.map(thread => {
          const session = sessions.get(thread.id);
          const current = session?.thread ?? thread;
          const item = new vscode.TreeItem(title(current));
          item.id = thread.id;
          item.description = session?.approvals.size ? 'Needs input' : session?.activeTurn ? 'Running' : path.basename(current.cwd);
          item.tooltip = `${title(current)}\n${current.cwd}`;
          item.iconPath = new vscode.ThemeIcon(session?.approvals.size ? 'warning' : session?.activeTurn ? 'sync' : 'comment');
          item.command = { command: `${ROOT}.open`, title: 'Open Session', arguments: [thread.id] };
          return item;
        });
        if (cursor) items.push({ label: 'Load more sessions', command: { command: `${ROOT}.more`, title: 'Load More' } });
        return items;
      },
      getTreeItem: item => item,
    },
  });
  context.subscriptions.push(output, change, view,
    { dispose() { clearTimeout(refreshTimer); const rpc = server; server = undefined; rpc?.close(); } },
    vscode.commands.registerCommand(`${ROOT}.new`, () => report(newSession)),
    vscode.commands.registerCommand(`${ROOT}.open`, id => report(() => openSession(id))),
    vscode.commands.registerCommand(`${ROOT}.refresh`, () => report(() => refresh())),
    vscode.commands.registerCommand(`${ROOT}.more`, () => report(() => refresh(true))),
    vscode.window.registerWebviewPanelSerializer(VIEW, {
      async deserializeWebviewPanel(panel, state) {
        if (typeof state?.id !== 'string') return panel.dispose();
        await report(() => openSession(state.id, panel));
      },
    }),
  );
}

module.exports = { activate };
