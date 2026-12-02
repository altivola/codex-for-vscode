const vscode = acquireVsCodeApi();
const byId = id => document.getElementById(id);
const timeline = byId('timeline');
const turns = byId('turns');
const requests = byId('requests');
const prompt = byId('prompt');
const send = byId('send');
const cards = new Map();
const pending = new Map();
let submitting = false;
let loadingEarlier = false;
let snapshot;
let state = vscode.getState() ?? {};
prompt.value = state.draft ?? '';

function post(type, fields = {}) {
  vscode.postMessage({ type, ...fields });
}

function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function saveDraft() {
  state = { ...state, draft: prompt.value };
  vscode.setState(state);
}

function formatMessage(body, text = '') {
  const chunks = text.split(/^\s*```[^\n]*\n?/m);
  body.replaceChildren(...chunks.map((chunk, index) =>
    element(index % 2 ? 'pre' : 'div', index % 2 ? 'code' : 'prose', chunk.replace(/^\n|\n$/g, ''))));
}

function renderItem(item, key) {
  let card = cards.get(key);
  const tool = !['userMessage', 'agentMessage', 'plan'].includes(item.type);
  if (!card) {
    const node = element(tool ? 'details' : 'article', tool ? 'tool' : `message ${item.type}`);
    const label = element(tool ? 'summary' : 'div', 'item-label');
    const body = element(tool ? 'pre' : 'div', 'item-body');
    node.append(label, body);
    card = { node, label, body };
    cards.set(key, card);
  }
  if (tool) {
    const name = item.label || { commandExecution: 'Command', fileChange: 'File changes' }[item.type] || 'Tool';
    const status = item.status === 'inProgress' ? ' · Running'
      : item.exitCode != null && item.exitCode !== 0 ? ` · Exit ${item.exitCode}`
        : ['failed', 'declined'].includes(item.status) ? ` · ${item.status}` : '';
    card.label.textContent = name + status;
  } else {
    card.label.textContent = { userMessage: 'You', agentMessage: 'Codex', plan: 'Plan' }[item.type];
  }
  if (card.text !== item.text) {
    card.text = item.text;
    if (item.type === 'agentMessage' || item.type === 'plan') formatMessage(card.body, item.text);
    else card.body.textContent = item.text ?? '';
  }
  card.body.hidden = !item.text;
  return card.node;
}

function align(parent, nodes) {
  let current = parent.firstChild;
  for (const node of nodes) {
    if (node === current) current = current.nextSibling;
    else parent.insertBefore(node, current);
  }
  while (current) {
    const next = current.nextSibling;
    current.remove();
    current = next;
  }
}

function renderRequest(request) {
  const card = element('section', 'request');
  card.append(element('h2', '', request.label));
  if (request.reason) card.append(element('p', '', request.reason));
  if (request.details) card.append(element('pre', '', request.details));
  const actions = element('div', 'request-actions');
  const accept = element('button', 'primary', request.kind === 'questions' ? 'Send answers' : 'Allow once');
  const decline = element('button', '', request.kind === 'questions' ? 'Skip' : 'Deny');
  if (request.kind === 'questions') {
    const inputs = request.questions.map(question => {
      const label = element('label', 'question', question.question);
      const input = element('input');
      if (question.options?.length) {
        const choices = element('datalist');
        choices.id = `choices-${crypto.randomUUID()}`;
        input.setAttribute('list', choices.id);
        for (const option of question.options) {
          const choice = element('option', '', option.description);
          choice.value = option.label;
          choices.append(choice);
        }
        label.append(choices);
      }
      label.append(input);
      card.append(label);
      return [question.id, input];
    });
    accept.addEventListener('click', () => post('answer', {
      id: request.id, answers: Object.fromEntries(inputs.map(([id, input]) => [id, input.value])),
    }));
    decline.addEventListener('click', () => post('answer', { id: request.id, answers: {} }));
  } else {
    accept.addEventListener('click', () => post('answer', { id: request.id, accept: true }));
    decline.addEventListener('click', () => post('answer', { id: request.id, accept: false }));
  }
  actions.append(decline, accept);
  card.append(actions);
  return card;
}

function updateComposer() {
  send.disabled = !snapshot?.connected || snapshot.busy || submitting || !prompt.value.trim();
  send.textContent = snapshot?.active ? 'Steer' : 'Send';
  byId('stop').hidden = !snapshot?.active;
  byId('stop').disabled = Boolean(snapshot?.busy);
  byId('hint').textContent = snapshot?.active ? 'Send a correction while Codex works' : 'Enter to send · Shift+Enter for a new line';
}

function render(data) {
  const oldHeight = timeline.scrollHeight;
  const oldTop = timeline.scrollTop;
  const pinned = oldHeight - oldTop - timeline.clientHeight < 50;
  snapshot = data;
  byId('title').textContent = data.title;
  byId('directory').textContent = data.cwd;
  byId('directory').title = data.cwd;
  const status = byId('status');
  status.textContent = !data.connected ? 'Disconnected' : data.approvals.length ? 'Needs input'
    : data.active ? 'Working' : data.busy ? 'Loading' : 'Ready';
  status.dataset.active = data.active;
  const error = byId('error');
  error.textContent = data.error ?? '';
  error.hidden = !data.error;
  byId('reconnect').hidden = data.connected;
  byId('older').hidden = !data.more;
  byId('older').disabled = data.busy;
  byId('empty').hidden = data.turns.length > 0 || data.busy || !data.connected;
  const used = new Set();
  const nodes = [];
  for (const turn of data.turns) {
    for (const item of turn.items) {
      const key = `${turn.id}/${item.id}`;
      used.add(key);
      nodes.push(renderItem(item, key));
    }
    if (turn.status === 'interrupted' || turn.status === 'failed') {
      nodes.push(element('div', 'turn-note', turn.error || (turn.status === 'interrupted' ? 'Turn interrupted' : 'Turn failed')));
    }
  }
  align(turns, nodes);
  for (const key of cards.keys()) if (!used.has(key)) cards.delete(key);
  const activeRequests = new Set();
  for (const request of data.approvals) {
    const key = String(request.id);
    activeRequests.add(key);
    if (!pending.has(key)) pending.set(key, renderRequest(request));
  }
  for (const key of pending.keys()) if (!activeRequests.has(key)) pending.delete(key);
  align(requests, [...pending.values()]);
  updateComposer();

  if (loadingEarlier && !data.busy) {
    timeline.scrollTop = oldTop + timeline.scrollHeight - oldHeight;
    loadingEarlier = false;
  } else if (pinned && !loadingEarlier) {
    timeline.scrollTop = timeline.scrollHeight;
  }
}

prompt.addEventListener('input', () => {
  saveDraft();
  updateComposer();
});
prompt.addEventListener('keydown', event => {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    byId('composer').requestSubmit();
  }
});
byId('composer').addEventListener('submit', event => {
  event.preventDefault();
  if (send.disabled) return;
  submitting = true;
  updateComposer();
  timeline.scrollTop = timeline.scrollHeight;
  post('send', { text: prompt.value });
});
byId('stop').addEventListener('click', () => post('stop'));
byId('reconnect').addEventListener('click', () => post('reconnect'));
byId('older').addEventListener('click', () => {
  loadingEarlier = true;
  post('older');
});
window.addEventListener('message', event => {
  const data = event.data;
  if (data.type === 'snapshot') render(data);
  if (data.type === 'thread') {
    state = { ...state, id: data.id };
    vscode.setState(state);
  }
  if (data.type === 'sent' || data.type === 'sendFailed') {
    submitting = false;
    if (data.type === 'sent' && prompt.value === data.text) {
      prompt.value = '';
      saveDraft();
    }
    updateComposer();
  }
});
post('ready');
