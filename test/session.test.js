const assert = require('node:assert/strict')
const test = require('node:test')
const { Session } = require('../src/session')
const { chatStatus } = require('../src/activity')

const thread = { name: 'A session', cwd: '/workspace' }
const reply = (id, text) => ({ id, type: 'agentMessage', text })

test('the most recent turn and approval state determine the visible status', () => {
  assert.equal(chatStatus({ type: 'notLoaded' }, 'failed', false, false), 'failed')
  assert.equal(chatStatus({ type: 'active' }, 'failed', false, false), 'working')
  const session = new Session({ cwd: '/workspace' })
  session.receive('turn/started', { turn: { id: 'turn', status: 'inProgress' } })
  assert.equal(session.snapshot().status, 'working')
  session.approvals.set('approval', { turnId: 'turn' })
  assert.equal(session.snapshot().status, 'waiting')
  session.receive('turn/completed', { turn: { id: 'turn', status: 'interrupted' } })
  assert.equal(session.snapshot().status, 'interrupted')
})

test('live activity describes a command while its details retain the exact invocation', () => {
  const session = new Session({ cwd: '/workspace' })
  session.receive('turn/started', { turn: { id: 'turn', status: 'inProgress' } })
  const command = '/bin/zsh -lc "cat /workspace/README.md"'
  session.receive('item/started', {
    turnId: 'turn',
    item: {
      id: 'command',
      type: 'commandExecution',
      status: 'inProgress',
      command,
      commandActions: [{ type: 'read', path: '/workspace/README.md' }],
    },
  })
  const snapshot = session.snapshot()
  assert.equal(snapshot.activity, 'Reading README.md')
  assert.equal(snapshot.turns[0].items[0].label, 'Read README.md')
  assert.equal(snapshot.turns[0].items[0].command, command)
  session.receive('item/completed', {
    turnId: 'turn',
    item: { id: 'command', type: 'commandExecution', status: 'completed', command },
  })
  session.receive('item/agentMessage/delta', { turnId: 'turn', itemId: 'reply', delta: 'The file says' })
  assert.equal(session.snapshot().activity, 'Writing a reply')
})

test('a follow-up prediction belongs only to the completed turn that requested it', () => {
  const session = new Session({ cwd: '/workspace' })
  session.receive('turn/completed', {
    turn: {
      id: 'first',
      status: 'completed',
      items: [reply('reply', 'The change is ready. Want me to run the tests?')],
    },
  })
  assert.equal(session.snapshot().suggestion, 'Yes, go ahead.')
  session.predictionTurnId = 'first'
  const update = { sourceTurnId: 'first', result: { type: 'completed', text: 'Run the sidebar tests.' } }
  assert.equal(session.receive('thread/prediction/updated', update), true)
  assert.equal(session.snapshot().suggestion, 'Run the sidebar tests.')
  session.receive('turn/started', { turn: { id: 'second', status: 'inProgress' } })
  assert.equal(session.receive('thread/prediction/updated', update), false)
  assert.equal(session.snapshot().suggestion, undefined)
})

test('an accepted first prompt gives an unnamed session a stable one-line title', () => {
  const session = new Session({ name: null, preview: '', cwd: '/workspace' })
  assert.equal(session.snapshot().title, 'New session')
  assert.equal(session.updateTitle({ preview: '  \nFix   the sidebar title\nSteps to reproduce' }), true)
  assert.equal(session.snapshot().title, 'Fix the sidebar title')
  assert.equal(session.updateTitle({ preview: 'Follow-up message' }), false)
  assert.equal(session.snapshot().title, 'Fix the sidebar title')
})

test('cached sessions pick up saved previews and keep manual names', () => {
  const session = new Session({ preview: '', cwd: '/workspace' })
  assert.equal(session.updateTitle({ preview: 'Review the existing chat' }), true)
  assert.equal(session.snapshot().title, 'Review the existing chat')
  assert.equal(session.updateTitle({ name: 'My review' }), true)
  assert.equal(session.updateTitle({ name: 'Stale name', preview: 'Another preview' }), false)
  assert.equal(session.snapshot().title, 'My review')
})

test('Auto uses native approval review with workspace permissions and manual profiles restore user review', () => {
  const session = new Session({ cwd: '/workspace' })
  session.defaultApprovalPolicy = 'untrusted'
  const auto = session.permissionSettings('Auto', true)
  assert.deepEqual(auto, {
    approvalsReviewer: 'auto_review',
    approvalPolicy: 'on-request',
    permissions: ':workspace',
  })
  session.approvalsReviewer = auto.approvalsReviewer
  assert.equal(session.snapshot().autoPermissions, true)
  const manual = session.permissionSettings(':read-only')
  assert.deepEqual(manual, {
    approvalsReviewer: 'user',
    approvalPolicy: 'untrusted',
    permissions: ':read-only',
  })
  session.approvalsReviewer = manual.approvalsReviewer
  assert.equal(session.snapshot().autoPermissions, false)
})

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
