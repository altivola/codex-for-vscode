#!/usr/bin/env node
const { createInterface } = require('node:readline')
const fs = require('node:fs')
const rl = createInterface({ input: process.stdin })
const write = (message) => console.log(JSON.stringify(message))
const notify = (method, params) => write({ method, params })
// Fake Codex app server for UI smoke tests. Never touches real chats.
// FIXTURE_DIR holds workspace/ and deleted.jsonl (the log of thread/delete calls).
const dir = process.env.FIXTURE_DIR || '/private/tmp/altivola-smoke'
const cwd = `${dir}/workspace`
const thread = (name) => ({
  id: name,
  name,
  cwd,
  model: 'Fixture Model',
  reasoningEffort: 'medium',
  updatedAt: 1796232000,
})
const work = { id: 'group-work', name: 'Smoke Group' }
const chats = [{ ...thread('Newest smoke chat'), section: work }, thread('Earlier smoke chat')]
const groups = [work]
let nextChat = 0
let nextTurn = 0
const profiles = [':workspace', ':read-only', ':danger-full-access']
const settings = new Map()
let signedIn = process.env.FIXTURE_SIGNED_OUT !== '1'
let loginTimer
const fixtureAccount = { type: 'chatgpt', email: 'fixture@example.invalid', planType: 'plus' }
const storedTurn = {
  id: 'saved',
  status: 'completed',
  startedAt: 1796231990,
  completedAt: 1796232000,
  items: [
    { id: 'u', type: 'userMessage', content: [{ type: 'text', text: 'Check the saved conversation' }] },
    {
      id: 'a',
      type: 'agentMessage',
      text: '## Saved reply text with needle\n\n- **Markdown works**\n\n```js\nconst x = 1;\n```',
    },
  ],
}
const fallback = {
  primary: { usedPercent: 27, windowDurationMins: 300, resetsAt: 1796239999 },
  secondary: { usedPercent: 46, windowDurationMins: 10080 },
  limitId: 'codex',
}
rl.on('line', (line) => {
  const { id, method, params } = JSON.parse(line)
  if (id === undefined) return
  let result = {}
  if (method === 'account/read') result = { account: signedIn ? fixtureAccount : null, requiresOpenaiAuth: true }
  if (method === 'account/login/start') {
    result = { type: 'chatgpt', authUrl: 'https://example.invalid/', loginId: 'fixture-login' }
    clearInterval(loginTimer)
    loginTimer = setInterval(() => {
      if (!fs.existsSync(`${dir}/complete-sign-in`)) return
      clearInterval(loginTimer)
      signedIn = true
      notify('account/login/completed', { loginId: 'fixture-login', success: true })
      notify('account/updated', { authMode: 'chatgpt', planType: 'plus' })
    }, 150)
  }
  if (method === 'account/login/cancel') {
    clearInterval(loginTimer)
    result = { status: 'canceled' }
  }
  if (method === 'account/usage/read')
    result = params?.threadId
      ? {
          threadUsage: {
            groups: [
              {
                model: 'Fixture model',
                inputTokens: 1024,
                cachedInputTokens: 512,
                outputTokens: 128,
              },
            ],
          },
        }
      : {
          summary: { lifetimeTokens: 2048, peakDailyTokens: 1536 },
          dailyUsageBuckets: [{ startDate: '2026-12-02', tokens: 1536 }],
        }
  if (method === 'threadSection/list') result = { data: groups }
  if (method === 'threadSection/create') {
    const section = { id: `group-${groups.length + 1}`, name: params.name }
    groups.push(section)
    result = { section }
  }
  if (method === 'thread/delete') {
    fs.appendFileSync(`${dir}/deleted.jsonl`, `${JSON.stringify(params.threadId)}\n`)
    const index = chats.findIndex((chat) => chat.id === params.threadId)
    if (index !== -1) chats.splice(index, 1)
    notify('thread/deleted', { threadId: params.threadId })
  }
  if (method === 'thread/section/move') {
    const current = chats.find((chat) => chat.id === params.threadId)
    current.section = groups.find((group) => group.id === params.sectionId) ?? null
  }
  if (method === 'thread/search')
    result = {
      data: chats
        .filter((chat) => (chat.name || chat.preview).toLowerCase().includes(params.searchTerm.toLowerCase()))
        .map((thread) => ({ thread, snippet: 'Saved reply text with needle' })),
    }
  if (method === 'thread/fork') {
    const created = thread('Branched from fixture')
    chats.unshift(created)
    result = { thread: created, model: 'Fixture model' }
  }
  if (method === 'permissionProfile/list') result = { data: profiles.map((id) => ({ id, allowed: true })) }
  if (method === 'thread/start') {
    const created = { ...thread(`fixture-chat-${++nextChat}`), name: null, preview: '' }
    chats.unshift(created)
    result = {
      thread: created,
      activePermissionProfile: { id: ':danger-full-access' },
      approvalPolicy: 'on-request',
      approvalsReviewer: 'user',
    }
  }
  if (method === 'thread/settings/update') {
    settings.set(params.threadId, params)
    fs.appendFileSync(`${dir}/settings.jsonl`, `${JSON.stringify(params)}\n`)
  }
  if (method === 'turn/start') {
    const current = chats.find((chat) => chat.id === params.threadId)
    const prompt = params.input.find((item) => item.type === 'text')?.text ?? ''
    current.preview ||= prompt
    fs.appendFileSync(`${dir}/turns.jsonl`, `${JSON.stringify({ settings: settings.get(current.id), ...params })}\n`)
    const turn = { id: `fixture-turn-${++nextTurn}`, status: 'inProgress', items: [] }
    result = { turn }
    const scope = { threadId: current.id, turnId: turn.id }
    notify('turn/started', { ...scope, turn })
    notify('item/completed', {
      ...scope,
      item: { id: 'fixture-prompt', type: 'userMessage', content: params.input },
    })
    const search = {
      id: 'fixture-search',
      type: 'commandExecution',
      command: '/bin/zsh -lc "rg -n title src"',
      commandActions: [{ type: 'search', path: 'src', query: 'title' }],
    }
    notify('item/completed', {
      ...scope,
      item: { ...search, status: 'completed', aggregatedOutput: 'src/session.js:3' },
    })
    const read = {
      id: 'fixture-read',
      type: 'commandExecution',
      command: '/bin/zsh -lc "cat README.md"',
      commandActions: [{ type: 'read', path: 'README.md' }],
    }
    notify('item/started', { ...scope, item: { ...read, status: 'inProgress' } })
    setTimeout(() => {
      notify('item/completed', { ...scope, item: { ...read, status: 'completed', aggregatedOutput: 'Fixture README' } })
      const item = { id: 'fixture-reply', type: 'agentMessage', text: 'The title is ready. Want me to add a test?' }
      notify('item/completed', { ...scope, item })
      notify('turn/completed', { ...scope, turn: { ...turn, status: 'completed', items: [] } })
    }, 7_000)
  }
  if (method === 'account/rateLimits/read') result = { rateLimits: fallback }
  if (method === 'thread/list') {
    const hits = params.archived
      ? []
      : chats.filter((chat) => !params.searchTerm || (chat.name || chat.preview).includes(params.searchTerm))
    result = params.cursor
      ? { data: hits.slice(1), nextCursor: null }
      : { data: hits.slice(0, 1), nextCursor: hits.length > 1 ? 'page-2' : null }
  }
  if (method === 'thread/read') result = { thread: chats.find((chat) => chat.id === params.threadId) }
  if (method === 'thread/turns/list') result = { data: [storedTurn], nextCursor: null }
  if (method === 'externalAgentConfig/detect') {
    result = {
      items: [
        { itemType: 'CONFIG', cwd: null },
        {
          itemType: 'SESSIONS',
          cwd: null,
          details: { sessions: [{ title: 'Fixture Claude chat', cwd, path: '/tmp/fixture-session.jsonl' }] },
        },
      ],
    }
  }
  if (method === 'externalAgentConfig/import') {
    if (
      params.migrationSource !== 'claude-code' ||
      params.migrationItems.length !== 1 ||
      params.migrationItems[0].details.sessions[0].title !== 'Fixture Claude chat'
    ) {
      write({ id, error: { message: 'Unexpected import parameters' } })
      return
    }
    result = { importId: 'smoke-import' }
    chats.unshift(thread('Imported smoke chat'))
    notify('externalAgentConfig/import/completed', {
      importId: 'smoke-import',
      itemTypeResults: [{ itemType: 'SESSIONS', successes: [{}], failures: [] }],
    })
  }
  write({ id, result })
})
