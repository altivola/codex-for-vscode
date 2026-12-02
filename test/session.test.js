const assert = require('node:assert/strict')
const test = require('node:test')
const { Session } = require('../src/session')

const thread = { name: 'A session', cwd: '/workspace' }
const reply = (id, text) => ({ id, type: 'agentMessage', text })

test('saved history merges before live output without replacing streamed text', () => {
  const session = new Session(thread)
  session.receive('item/agentMessage/delta', { turnId: 'current', itemId: 'reply', delta: 'Live reply' })
  session.mergeTurns(
    [
      { id: 'earlier', status: 'completed', items: [reply('old', 'Earlier reply')] },
      {
        id: 'current',
        status: 'inProgress',
        items: [
          { id: 'prompt', type: 'userMessage', content: [{ type: 'text', text: 'Hello' }] },
          reply('reply', 'Stale reply'),
        ],
      },
    ],
    { history: true, prepend: true },
  )
  assert.deepEqual(
    session.snapshot().turns.flatMap((turn) => turn.items.map((item) => item.text)),
    ['Earlier reply', 'Hello', 'Live reply'],
  )
})

test('live command output stays available and turn completion clears approvals', () => {
  const session = new Session(thread)
  const item = { id: 'cmd', type: 'commandExecution', command: 'pwd', status: 'inProgress' }
  session.receive('turn/started', { turn: { id: 'turn', status: 'inProgress', items: [] } })
  session.receive('item/started', { turnId: 'turn', item })
  session.receive('item/commandExecution/outputDelta', { turnId: 'turn', itemId: 'cmd', delta: '/workspace\n' })
  session.approvals.set('approval', { turnId: 'turn' })
  session.receive('item/completed', { turnId: 'turn', item: { ...item, status: 'completed', exitCode: 0 } })
  session.receive('turn/completed', { turn: { id: 'turn', status: 'completed', items: [] } })
  const snapshot = session.snapshot()
  assert.equal(snapshot.active, false)
  assert.deepEqual(snapshot.approvals, [])
  assert.equal(snapshot.turns[0].items[0].text, '/workspace\n')
})

test('parallel chats keep turns, plan steps, and context separate', () => {
  const sidebar = new Session({ id: 'sidebar', name: 'Sidebar', cwd: '/sidebar' })
  const tab = new Session({ id: 'tab', name: 'Editor tab', cwd: '/tab' })
  sidebar.receive('turn/started', { turn: { id: 'one', status: 'inProgress' } })
  tab.receive('turn/started', { turn: { id: 'two', status: 'inProgress' } })
  sidebar.receive('turn/plan/updated', {
    explanation: 'Explore',
    plan: [{ step: 'Read the files', status: 'inProgress' }],
  })
  sidebar.attachments.set('file', { label: 'README.md', text: 'File: /sidebar/README.md' })
  tab.receive('turn/completed', { turn: { id: 'two', status: 'completed' } })
  assert.equal(sidebar.snapshot().active, true)
  assert.equal(tab.snapshot().active, false)
  assert.equal(sidebar.snapshot().plan.steps[0].step, 'Read the files')
  assert.equal(tab.snapshot().plan, undefined)
  assert.deepEqual(sidebar.snapshot().attachments, [{ id: 'file', label: 'README.md' }])
  assert.deepEqual(tab.snapshot().attachments, [])
})

test('saved timestamps and live token usage appear in a chat snapshot', () => {
  const session = new Session({ id: 'chat', cwd: '/example' })
  session.mergeTurns([{ id: 'turn', startedAt: 100, completedAt: 102, status: 'completed' }], { history: true })
  assert.equal(
    session.receive('thread/tokenUsage/updated', {
      tokenUsage: { last: { inputTokens: 30 }, modelContextWindow: 100 },
    }),
    true,
  )
  const snapshot = session.snapshot()
  assert.equal(snapshot.turns[0].startedAt, 100)
  assert.equal(snapshot.turns[0].completedAt, 102)
  assert.deepEqual(snapshot.contextUsage, { input: 30, limit: 100 })
})

test('a native Codex review result reopens as a readable reply', () => {
  const session = new Session({ id: 'chat', cwd: '/example' })
  session.mergeTurns(
    [
      {
        id: 'review',
        status: 'completed',
        items: [{ id: 'result', type: 'exitedReviewMode', review: 'No issues found.' }],
      },
    ],
    { history: true },
  )
  const [turn] = session.snapshot().turns
  assert.equal(turn.items[0].type, 'agentMessage')
  assert.equal(turn.items[0].text, 'No issues found.')
})
