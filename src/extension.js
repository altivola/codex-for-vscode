const vscode = require('vscode');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { AppServer } = require('./rpc');
const { Session, title } = require('./session');
const { imageInput, MAX_PASTED_IMAGE_BYTES } = require('./images');
const { showMcp, showPlugins, showUsage } = require('./actions');
const { patchSides } = require('./diffs');

const VIEW = 'codexForVscode.chat';
const ROOT = 'codexForVscode';
const SIDEBAR = `${ROOT}.conversation`;
const THREAD_FILTER = { sortKey: 'updated_at', sourceKinds: ['cli', 'vscode', 'appServer'], currentAccountOnly: true };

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

function attachPanel(panel, context, inSidebar = false) {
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
<body class="${inSidebar ? 'sidebar' : 'editor'}">
<header class="session-header">
  <div class="identity">
    <span class="mark" aria-hidden="true">&gt;_</span>
    <div class="workspace"><h1 id="title">New session</h1><span id="directory"></span></div>
  </div>
  <span id="status" role="status"></span>
  <button type="button" id="open-tab" hidden title="Open this conversation in an editor tab" aria-label="Open in Editor Tab">↗</button>
</header>
<main id="timeline" aria-label="Conversation">
  <div class="conversation">
    <button type="button" id="older" hidden>Load earlier turns</button>
    <div id="welcome" class="welcome"${inSidebar ? '' : ' hidden'}>
      <button type="button" id="start">New chat</button>
      <button type="button" id="resume">Find a chat</button>
    </div>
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
    <div id="error" role="alert" hidden></div>
    <div id="paste-notice" role="status" hidden></div>
    <form id="composer" hidden>
      <label class="sr-only" for="prompt">Message Codex</label>
      <textarea id="prompt" rows="2" data-image-limit="${MAX_PASTED_IMAGE_BYTES}" placeholder="Message Codex"></textarea>
      <div id="attachments" class="attachments"></div>
      <div class="actions">
        <button type="button" id="attach" title="Add files, images, or editor selection. You can also paste images here.">+ Context</button>
        <button type="button" id="options" title="Choose model, reasoning, and mode">Model &amp; mode</button>
        <button type="button" id="slash" aria-label="Chat commands" title="Chat commands">/</button>
        <span id="hint"></span>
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
  const status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 50);
  status.text = '$(comment-discussion) Altivola';
  status.tooltip = 'Open Altivola Codex chat';
  status.command = `${ROOT}.focus`;
  status.show();
  const sessions = new Map();
  let server;
  let threads = [];
  let cursor;
  let loaded = false;
  let listVersion = 0;
  let refreshTimer;
  let sidebar;
  let sidebarId = context.workspaceState.get('sidebarThread');
  let sidebarVersion = 0;
  let lastEditor = vscode.window.activeTextEditor;
  let lastChat;
  let sidebarFocus = false;
  const patches = new Map();

  function sendBinding(target, session) {
    target.session = session;
    target.binding = randomBytes(12).toString('hex');
    void target.webview.postMessage({ type: 'thread', id: session?.thread.id, binding: target.binding });
    if (session) {
      publish(session);
      if (target.focus) {
        target.focus = false;
        void target.webview.postMessage({ type: 'focus', binding: target.binding });
      }
    }
  }

  function publishTo(target, session) {
    if (!target?.ready || target.session !== session) return;
    void target.webview.postMessage({ type: 'snapshot', binding: target.binding, ...session.snapshot(),
      connected: Boolean(server && !server.closed) });
  }

  function publish(session) {
    if (session.publishTimer) return;
    session.publishTimer = setTimeout(() => {
      session.publishTimer = undefined;
      if (session.panel) session.panel.title = title(session.thread);
      publishTo(session.editor, session);
      publishTo(sidebar, session);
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
      session.approvals.set(String(message.id), { id: message.id, turnId, itemId, kind, label: label[kind], reason, details, permissions, questions });
      publish(session);
      change.fire();
      if (!session.panel && sidebar?.session !== session) void vscode.window.showInformationMessage(`Codex needs input in ${title(session.thread)}.`, 'Open Session')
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
      limit: 50, cursor: more ? cursor : undefined, ...THREAD_FILTER,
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
    if (session.busy || session.archiving) return false;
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
      focusTarget(session.editor);
      return;
    }
    const panel = restoredPanel ?? vscode.window.createWebviewPanel(VIEW, title(session.thread), vscode.ViewColumn.Active, {
      retainContextWhenHidden: true,
    });
    session.panel = panel;
    panel.title = title(session.thread);
    panel.iconPath = vscode.Uri.joinPath(context.extensionUri, 'media', 'sessions.svg');
    const target = bindWebview(panel, session);
    session.editor = target;
    target.focus = !restoredPanel;
    if (!restoredPanel) lastChat = session;
    const viewState = panel.onDidChangeViewState(({ webviewPanel }) => {
      if (webviewPanel.active) lastChat = session;
    });
    panel.onDidDispose(() => {
      viewState.dispose();
      target.messages.dispose();
      session.panel = undefined;
      session.editor = undefined;
    });
    if (!session.historyLoaded) void loadHistory(session);
  }

  function bindWebview(view, session, inSidebar = false) {
    const target = { webview: view.webview, session, ready: false, inSidebar };
    target.messages = target.webview.onDidReceiveMessage(async message => {
      if (!message || typeof message !== 'object') return;
      if (message.type === 'ready') {
        target.ready = true;
        sendBinding(target, target.session);
        return;
      }
      if (message.binding !== target.binding) return;
      const current = target.session;
      if (current) lastChat = current;
      if (message.type === 'new' && inSidebar) return report(() => newSession(true));
      if (message.type === 'find' && inSidebar) return report(() => findSession(true));
      if (!current) return;
      if (message.type === 'openTab' && inSidebar) return showPanel(current);
      if (message.type === 'configure') return report(() => configure(current));
      if (message.type === 'slash') return report(() => showSlashCommands(current, inSidebar));
      if (message.type === 'approvePlan') return run(current, () => approvePlan(current, message.text));
      if (message.type === 'pasteImage') {
        let error;
        try {
          const image = imageInput(message.url);
          const imageCount = [...current.attachments.values()].filter(item => item.clipboardImage).length;
          if (imageCount >= 4) throw new Error('Up to four pasted images per message. Remove one or send them first.');
          current.attachments.set(randomBytes(12).toString('hex'), { label: 'Pasted image', clipboardImage: image });
          publish(current);
        } catch (cause) {
          error = cause.message;
        }
        void target.webview.postMessage({ type: 'pasteResult', binding: message.binding, error });
        return;
      }
      if (message.type === 'context') return report(() => addContext(target, current, message.fileOnly === true));
      if (message.type === 'forkHere') return report(() => forkSession(current, message.turnId));
      if (message.type === 'patch') return report(() => showPatch(current, message));
      if (message.type === 'send' && typeof message.text === 'string') {
        const ids = Array.isArray(message.attachments) ? message.attachments : [];
        const attachments = ids.map(id => current.attachments.get(id)).filter(Boolean);
        if (!message.text.trim() && !attachments.length) {
          void target.webview.postMessage({ type: 'sendFailed', requestId: message.requestId, id: current.thread.id });
          return;
        }
        const editor = vscode.window.activeTextEditor ?? lastEditor;
        const editorContext = automaticContext(current, editor);
        const text = [message.text.trim(), ...new Set([...attachments.map(item => item.text), editorContext])]
          .filter(Boolean).join('\n\n');
        const input = text ? [{ type: 'text', text, text_elements: [] }] : [];
        for (const item of attachments) {
          if (item.image) input.push({ type: 'localImage', path: item.image });
          if (item.clipboardImage) input.push(item.clipboardImage);
        }
        const accepted = await run(current, () => sendTurn(current, input));
        if (accepted) for (const id of ids) current.attachments.delete(id);
        void target.webview.postMessage({ type: accepted ? 'sent' : 'sendFailed', requestId: message.requestId,
          id: current.thread.id, text: message.text });
      }
      if (message.type === 'stop' && current.activeTurn) {
        await run(current, () => request('turn/interrupt', { threadId: current.thread.id, turnId: current.activeTurn }));
      }
      if (message.type === 'older' && current.cursor) await run(current, () => older(current));
      if (message.type === 'reconnect') {
        if (await run(current, () => request('account/read', { refreshToken: false }))) await loadHistory(current);
      }
      if (message.type === 'answer') await run(current, () => answer(current, message));
      if (message.type === 'removeContext') {
        current.attachments.delete(message.id);
        publish(current);
      }
    });
    attachPanel(view, context, inSidebar);
    return target;
  }

  async function approvePlan(session, text) {
    if (session.activeTurn || session.mode !== 'plan' || typeof text !== 'string' || !text.trim()) return;
    await sendTurn(session, [{ type: 'text', text: `Implement the approved plan below.\n\n${text.trim()}`, text_elements: [] }], 'default');
    session.mode = 'default';
  }

  async function sendTurn(session, input, mode = session.mode) {
    const threadId = session.thread.id;
    if (session.activeTurn) {
      await request('turn/steer', { threadId, expectedTurnId: session.activeTurn, input });
      return;
    }
    if (!session.resumed) {
      const { thread, model } = await request('thread/resume', { threadId, excludeTurns: true });
      session.thread = thread;
      session.defaultModel = model;
      session.resumed = true;
    }
    const params = { threadId, input, permissions: session.permissionProfile };
    if (mode) {
      params.collaborationMode = { mode, settings: {
        model: session.model ?? session.defaultModel,
        reasoning_effort: session.effort ?? null,
        developer_instructions: null,
      } };
    } else {
      params.model = session.model;
      params.effort = session.effort;
    }
    const { turn } = await request('turn/start', params);
    if (turn && !session.turns.has(turn.id)) session.receive('turn/started', { turn });
  }

  async function configure(session) {
    if (session.activeTurn || session.busy) return;
    const choices = [
      { label: 'Mode', id: 'mode', description: session.mode === 'plan' ? 'Plan' : 'Default' },
      { label: 'Model and reasoning', id: 'model', description: session.model ?? session.defaultModel },
      { label: 'Permissions', id: 'permissions', description: session.permissionProfile ?? 'Codex configuration' },
    ];
    const choice = await vscode.window.showQuickPick(choices, { title: 'Codex chat options' });
    if (!choice) return;
    if (choice.id === 'mode') {
      const { data } = await request('collaborationMode/list', {});
      const modes = data.filter(mode => ['plan', 'default'].includes(mode.mode));
      const selected = await vscode.window.showQuickPick(modes.map(mode => ({ label: mode.name, mode: mode.mode })),
        { title: 'Codex collaboration mode' });
      if (selected && !session.activeTurn && !session.busy) session.mode = selected.mode;
    } else if (choice.id === 'permissions') {
      const { data } = await request('permissionProfile/list', { cwd: session.thread.cwd });
      const profiles = data.filter(profile => profile.allowed).map(profile => ({ label: profile.id, detail: profile.description }));
      if (!profiles.length) {
        void vscode.window.showInformationMessage('Codex did not return any selectable permission profiles.');
        return;
      }
      const profile = await vscode.window.showQuickPick(profiles, { title: 'Permission profile for this chat' });
      if (profile && !session.activeTurn && !session.busy) session.permissionProfile = profile.label;
    } else {
      const { data } = await request('model/list', {});
      const selected = await vscode.window.showQuickPick(data.map(model => ({
        label: model.displayName, description: model.isDefault ? 'Default' : undefined, model,
      })), { title: 'Codex model' });
      if (!selected) return;
      const efforts = selected.model.supportedReasoningEfforts ?? [];
      const reasoning = efforts.length ? await vscode.window.showQuickPick(efforts.map(effort => ({
        label: effort.reasoningEffort, description: effort.description, effort: effort.reasoningEffort,
      })), { title: 'Reasoning effort' }) : undefined;
      if (!session.activeTurn && !session.busy) {
        session.model = selected.model.model;
        session.effort = reasoning?.effort ?? selected.model.defaultReasoningEffort;
      }
    }
    publish(session);
  }

  function editorAttachment(editor, includeSelection) {
    const file = editor.document.uri.fsPath;
    const selection = editor.selection;
    const attachment = { label: vscode.workspace.asRelativePath(editor.document.uri), text: `File: ${file}` };
    if (includeSelection && !selection.isEmpty) {
      const end = selection.end.character === 0 && selection.end.line > selection.start.line ? selection.end.line : selection.end.line + 1;
      attachment.label += `:${selection.start.line + 1}-${end}`;
      attachment.text += ` (lines ${selection.start.line + 1}–${end})\n${editor.document.getText(selection).slice(0, 30_000)}`;
    }
    return attachment;
  }

  function automaticContext(session, editor) {
    if (editor?.document.uri.scheme !== 'file') return undefined;
    const configuration = vscode.workspace.getConfiguration(ROOT, editor.document.uri);
    const selection = configuration.get('attachSelection', false) && !editor.selection.isEmpty;
    if (!selection && !configuration.get('attachOpenFile', false)) return undefined;
    const relative = path.relative(session.thread.cwd, editor.document.uri.fsPath);
    if (path.isAbsolute(relative) || relative === '..' || relative.startsWith(`..${path.sep}`)) return undefined;
    return editorAttachment(editor, selection).text;
  }

  async function showSlashCommands(session, inSidebar) {
    const options = [
      ['/new', 'Start a new chat', () => newSession(inSidebar)],
      ['/resume', 'Find a saved chat', () => findSession(inSidebar)],
      ['/model', 'Set the model, reasoning, or permissions', () => configure(session)],
      ['/usage', 'See Codex usage and reset times', () => showUsage(request)],
      ['/mcp', 'Inspect tools and reload MCP servers', () => showMcp(request, session)],
      ['/plugins', 'Browse or manage Codex plugins', () => showPlugins(request, session.thread.cwd)],
      ['/terminal', 'Open Codex in the integrated terminal', () => openTerminal(session.thread.cwd)],
    ];
    if (!session.activeTurn && session.resumed && session.turns.size) {
      options.push(['/compact', 'Compact this conversation', () => run(session,
        () => request('thread/compact/start', { threadId: session.thread.id }))]);
    }
    const selected = await vscode.window.showQuickPick(options.map(([label, description, action]) => ({ label, description, action })),
      { title: 'Codex chat commands', matchOnDescription: true });
    if (selected) await selected.action();
  }

  function openTerminal(cwd = defaultCwd()) {
    const terminal = vscode.window.createTerminal({ name: 'Altivola Codex', cwd, shellPath: executable() });
    terminal.show();
  }

  function focusTarget(target) {
    if (!target) return;
    if (target.ready) void target.webview.postMessage({ type: 'focus', binding: target.binding });
    else target.focus = true;
  }

  async function focusChat() {
    if (vscode.workspace.getConfiguration(ROOT).get('preferredLocation') === 'sidebar') {
      if (sidebar?.session) {
        await vscode.commands.executeCommand(`${SIDEBAR}.focus`);
        focusTarget(sidebar);
      } else {
        sidebarFocus = true;
        await vscode.commands.executeCommand(`${SIDEBAR}.focus`);
        if (sidebar?.session) focusTarget(sidebar);
        else if (!sidebarId) await newSession(true);
      }
    } else if (lastChat?.panel) {
      lastChat.panel.reveal();
      focusTarget(lastChat.editor);
    } else {
      await newSession();
    }
  }

  async function addContext(target, session, fileOnly) {
    const editor = vscode.window.activeTextEditor ?? lastEditor;
    const choices = [
      { label: 'Workspace file', kind: 'file' },
      { label: 'Image from disk', kind: 'image' },
    ];
    if (editor?.document.uri.scheme === 'file') choices.unshift({ label: editor.selection.isEmpty ? 'Active file' : 'Editor selection', kind: 'editor' });
    const choice = fileOnly ? { kind: 'file' } : await vscode.window.showQuickPick(choices, { title: 'Add context to Codex' });
    if (!choice) return;
    let attachment;
    if (choice.kind === 'editor') {
      attachment = editorAttachment(editor, true);
    } else if (choice.kind === 'image') {
      const picked = await vscode.window.showOpenDialog({ canSelectMany: false, filters: { Images: ['png', 'jpg', 'jpeg', 'webp', 'gif'] } });
      if (picked?.[0]?.scheme === 'file') attachment = { label: path.basename(picked[0].fsPath), image: picked[0].fsPath };
    } else {
      const file = await pickWorkspaceFile(session.thread.cwd);
      if (file) attachment = { label: path.relative(session.thread.cwd, file), text: `File: ${file}` };
    }
    if (attachment && target.session === session) {
      session.attachments.set(randomBytes(12).toString('hex'), attachment);
      publish(session);
    }
  }

  function pickWorkspaceFile(cwd) {
    const pick = vscode.window.createQuickPick();
    pick.title = 'Reference a workspace file';
    pick.placeholder = 'Search filenames in this chat’s working directory';
    const cancellationToken = randomBytes(12).toString('hex');
    let version = 0;
    let timer;
    return new Promise(resolve => {
      let selected;
      pick.onDidChangeValue(query => {
        const requestVersion = ++version;
        clearTimeout(timer);
        pick.items = [];
        pick.busy = Boolean(query.trim());
        if (!pick.busy) return;
        timer = setTimeout(async () => {
          try {
            const { files } = await request('fuzzyFileSearch', { query, roots: [cwd], cancellationToken });
            if (version !== requestVersion) return;
            pick.items = files.filter(file => file.match_type === 'file').slice(0, 100).map(file => ({
              label: file.path, file: path.resolve(file.root, file.path),
            }));
          } catch (error) {
            if (version === requestVersion) {
              pick.placeholder = error.message;
              logError(error);
            }
          } finally {
            if (version === requestVersion) pick.busy = false;
          }
        }, 130);
      });
      pick.onDidAccept(() => {
        selected = pick.selectedItems[0]?.file;
        if (selected) pick.hide();
      });
      pick.onDidHide(() => {
        ++version;
        clearTimeout(timer);
        pick.dispose();
        resolve(selected);
      });
      pick.show();
    });
  }

  async function showPatch(session, { turnId, itemId }) {
    const item = session.turns.get(turnId)?.items.get(itemId);
    if (item?.type !== 'fileChange' || !item.text) return;
    const changes = item.changes ?? [];
    let change = changes[0];
    if (changes.length > 1) {
      const picked = await vscode.window.showQuickPick(changes.map(file => ({ label: file.path, file })),
        { title: 'Review changed file' });
      if (!picked) return;
      change = picked.file;
    }
    const sides = change && patchSides(change.diff);
    if (sides) {
      const filename = path.basename(change.path);
      const before = patchDocument(filename, sides.before);
      const after = patchDocument(filename, sides.after);
      try {
        await vscode.commands.executeCommand('vscode.diff', before, after, `${filename} (Codex patch preview)`,
          { viewColumn: vscode.ViewColumn.Beside, preview: true });
      } finally {
        patches.delete(before.toString());
        patches.delete(after.toString());
      }
      return;
    }
    const uri = patchDocument('Codex changes.diff', change?.diff || item.text);
    try {
      const document = await vscode.workspace.openTextDocument(uri);
      await vscode.window.showTextDocument(document, { viewColumn: vscode.ViewColumn.Beside, preview: true });
    } finally {
      patches.delete(uri.toString());
    }
  }

  function patchDocument(filename, content) {
    const uri = vscode.Uri.from({ scheme: 'altivola-codex-diff', path: `/${filename}`,
      query: randomBytes(12).toString('hex') });
    patches.set(uri.toString(), content);
    return uri;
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

  async function getSession(id) {
    if (!sessions.has(id)) {
      const { thread } = await request('thread/read', { threadId: id });
      if (!sessions.has(id)) sessions.set(id, new Session(thread));
    }
    return sessions.get(id);
  }

  async function openSession(id, restoredPanel) {
    try {
      showPanel(await getSession(id), restoredPanel);
    } catch (error) {
      restoredPanel?.dispose();
      throw error;
    }
  }

  async function showInSidebar(session) {
    const version = ++sidebarVersion;
    sidebarId = session?.thread.id;
    await context.workspaceState.update('sidebarThread', sidebarId);
    await vscode.commands.executeCommand(`${SIDEBAR}.focus`);
    if (!sidebar || version !== sidebarVersion) return;
    sidebar.focus = Boolean(session);
    sidebarFocus = false;
    sendBinding(sidebar, session);
    if (session && !session.historyLoaded) void loadHistory(session);
  }

  async function newSession(inSidebar = false) {
    const editor = vscode.window.activeTextEditor ?? lastEditor;
    const cwd = (editor && vscode.workspace.getWorkspaceFolder(editor.document.uri)?.uri.fsPath) ?? defaultCwd();
    const { thread, model } = await request('thread/start', { cwd });
    const session = new Session(thread);
    session.resumed = true;
    session.defaultModel = model;
    session.historyLoaded = true;
    sessions.set(thread.id, session);
    threads.unshift(thread);
    change.fire();
    if (inSidebar) await showInSidebar(session);
    else showPanel(session);
  }

  async function findSession(inSidebar = false, archived = false) {
    const query = await vscode.window.showInputBox({ title: archived ? 'Find an archived chat' : 'Find a Codex chat',
      placeHolder: 'Search by conversation title' });
    if (query === undefined) return;
    const { data } = await request('thread/list', { ...THREAD_FILTER, limit: 100, archived, searchTerm: query.trim() || undefined });
    const choices = archived ? data : [...new Map([...threads.filter(thread =>
      title(sessions.get(thread.id)?.thread ?? thread).toLowerCase().includes(query.trim().toLowerCase())),
    ...data].map(thread => [thread.id, thread])).values()];
    const picked = await vscode.window.showQuickPick(choices.map(thread => ({
      label: title(sessions.get(thread.id)?.thread ?? thread), description: thread.cwd, id: thread.id,
    })), { title: archived ? 'Restore an archived chat' : 'Open a Codex chat', matchOnDescription: true });
    if (!picked) return;
    if (archived) {
      await request('thread/unarchive', { threadId: picked.id });
      await refresh();
    }
    if (inSidebar) await showInSidebar(await getSession(picked.id));
    else await openSession(picked.id);
  }

  async function manageSession(action, item) {
    if (!item?.id) return;
    const session = await getSession(item.id);
    if (action === 'rename') {
      const name = (await vscode.window.showInputBox({ title: 'Rename Codex chat', value: title(session.thread) }))?.trim();
      if (!name) return;
      await request('thread/name/set', { threadId: item.id, name });
      session.thread.name = name;
      publish(session);
      change.fire();
      return;
    }
    if (action === 'fork') return forkSession(session);
    if (session.busy || session.activeTurn || session.approvals.size) throw new Error('Wait for this chat to finish before archiving it.');
    session.archiving = true;
    try {
      await request('thread/archive', { threadId: item.id });
      session.panel?.dispose();
      if (sidebarId === item.id) await showInSidebar(undefined);
      sessions.delete(item.id);
      threads = threads.filter(thread => thread.id !== item.id);
      change.fire();
      await refresh();
    } finally {
      session.archiving = false;
    }
  }

  async function forkSession(session, beforeTurnId) {
    if (beforeTurnId && !session.turns.has(beforeTurnId)) return;
    const { thread, model } = await request('thread/fork', { threadId: session.thread.id, beforeTurnId,
      excludeTurns: true, deferGoalContinuation: true });
    const fork = new Session(thread);
    fork.resumed = true;
    fork.defaultModel = model;
    sessions.set(thread.id, fork);
    threads.unshift(thread);
    change.fire();
    showPanel(fork);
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
          item.contextValue = 'codexSession';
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
  context.subscriptions.push(output, change, view, status,
    vscode.window.onDidChangeActiveTextEditor(editor => { if (editor) lastEditor = editor; }),
    vscode.workspace.registerTextDocumentContentProvider('altivola-codex-diff', {
      provideTextDocumentContent: uri => patches.get(uri.toString()) ?? '',
    }),
    vscode.window.registerWebviewViewProvider(SIDEBAR, {
      async resolveWebviewView(webviewView) {
        const target = bindWebview(webviewView, undefined, true);
        sidebar = target;
        webviewView.onDidDispose(() => {
          target.messages.dispose();
          if (sidebar === target) sidebar = undefined;
        });
        const version = sidebarVersion;
        const id = sidebarId;
        if (!id) return;
        try {
          const session = await getSession(id);
          if (sidebar !== target || version !== sidebarVersion) return;
          target.focus = sidebarFocus;
          sidebarFocus = false;
          if (target.ready) sendBinding(target, session);
          else target.session = session;
          if (!session.historyLoaded) void loadHistory(session);
        } catch (error) {
          logError(error);
        }
      },
    }, { webviewOptions: { retainContextWhenHidden: true } }),
    { dispose() { clearTimeout(refreshTimer); const rpc = server; server = undefined; rpc?.close(); } },
    vscode.commands.registerCommand(`${ROOT}.new`, () => report(() => newSession())),
    vscode.commands.registerCommand(`${ROOT}.focus`, () => report(focusChat)),
    vscode.commands.registerCommand(`${ROOT}.terminal`, () => report(() => openTerminal())),
    vscode.commands.registerCommand(`${ROOT}.usage`, () => report(() => showUsage(request))),
    vscode.commands.registerCommand(`${ROOT}.plugins`, () => report(() => showPlugins(request, defaultCwd()))),
    vscode.commands.registerCommand(`${ROOT}.newSidebar`, () => report(() => newSession(true))),
    vscode.commands.registerCommand(`${ROOT}.find`, () => report(() => findSession())),
    vscode.commands.registerCommand(`${ROOT}.findSidebar`, () => report(() => findSession(true))),
    vscode.commands.registerCommand(`${ROOT}.archived`, () => report(() => findSession(false, true))),
    vscode.commands.registerCommand(`${ROOT}.openSidebar`, item => report(async () => showInSidebar(await getSession(item.id)))),
    ...['rename', 'fork', 'archive'].map(action => vscode.commands.registerCommand(`${ROOT}.${action}`, item => report(() => manageSession(action, item)))),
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
