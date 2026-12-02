const assert = require('node:assert/strict');
const test = require('node:test');
const { Session } = require('../src/session');

const thread = { name: 'A session', cwd: '/workspace' };
const reply = (id, text) => ({ id, type: 'agentMessage', text });

test('saved history merges before live output without replacing streamed text', () => {
  const session = new Session(thread);
  session.receive('item/agentMessage/delta', { turnId: 'current', itemId: 'reply', delta: 'Live reply' });
  session.mergeTurns([
    { id: 'earlier', status: 'completed', items: [reply('old', 'Earlier reply')] },
    { id: 'current', status: 'inProgress', items: [
      { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Hello' }] },
      reply('reply', 'Stale reply'),
    ] },
  ], { history: true, prepend: true });
  assert.deepEqual(session.snapshot().turns.flatMap(turn => turn.items.map(item => item.text)), [
    'Earlier reply', 'Hello', 'Live reply',
  ]);
});

test('live command output stays available and turn completion clears approvals', () => {
  const session = new Session(thread);
  const item = { id: 'cmd', type: 'commandExecution', command: 'pwd', status: 'inProgress' };
  session.receive('turn/started', { turn: { id: 'turn', status: 'inProgress', items: [] } });
  session.receive('item/started', { turnId: 'turn', item });
  session.receive('item/commandExecution/outputDelta', { turnId: 'turn', itemId: 'cmd', delta: '/workspace\n' });
  session.approvals.set('approval', { turnId: 'turn' });
  session.receive('item/completed', { turnId: 'turn', item: { ...item, status: 'completed', exitCode: 0 } });
  session.receive('turn/completed', { turn: { id: 'turn', status: 'completed', items: [] } });
  const snapshot = session.snapshot();
  assert.equal(snapshot.active, false);
  assert.deepEqual(snapshot.approvals, []);
  assert.equal(snapshot.turns[0].items[0].text, '/workspace\n');
});
