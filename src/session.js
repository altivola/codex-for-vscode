const { chatStatus, commandLabels, statusLabels } = require('./activity')

const MAX_OUTPUT = 30_000

function title(thread) {
  const preview = thread.preview?.trim().split(/\r?\n/, 1)[0]
  return (thread.name?.trim() || preview || 'New session').replace(/\s+/g, ' ').slice(0, 96).trimEnd()
}

function itemView(item) {
  const { id, type, status } = item
  const view = { id, type, status }
  switch (type) {
    case 'userMessage':
      return {
        ...view,
        text: item.content
          .map((input) => (input.type === 'text' ? input.text : `[${input.type} attachment]`))
          .join('\n'),
      }
    case 'agentMessage':
    case 'plan':
      return { ...view, text: item.text }
    case 'exitedReviewMode':
      return { ...view, type: 'agentMessage', text: item.review }
    case 'commandExecution':
      return {
        ...view,
        ...commandLabels(item.commandActions, item.command),
        command: item.command,
        text: item.aggregatedOutput?.slice(-MAX_OUTPUT) ?? '',
        exitCode: item.exitCode,
      }
    case 'fileChange':
      return {
        ...view,
        label: item.changes.map((change) => change.path).join(', '),
        text: item.changes
          .map((change) => change.diff)
          .join('\n')
          .slice(0, MAX_OUTPUT),
        changes: item.changes,
      }
    case 'mcpToolCall':
      return { ...view, label: `${item.server} · ${item.tool}`, text: item.error?.message ?? '' }
    case 'dynamicToolCall':
      return { ...view, label: item.tool }
    default:
      return undefined
  }
}

class Session {
  // Set by the extension while the chat is open. Declared here for the type checker.
  /** @type {any} */ activeTurn
  /** @type {any} */ busy
  /** @type {any} */ cursor
  /** @type {any} */ error
  /** @type {any} */ mode
  /** @type {any} */ plan
  /** @type {any} */ tokenUsage
  /** @type {any} */ model
  /** @type {any} */ modelDisplayName
  /** @type {any} */ defaultModel
  /** @type {any} */ effort
  /** @type {any} */ defaultEffort
  /** @type {any} */ permissionProfile
  /** @type {any} */ defaultPermissionProfile
  /** @type {any} */ defaultApprovalPolicy
  /** @type {string | undefined} */ approvalsReviewer
  /** @type {{ approvalsReviewer: 'auto_review' | 'user', approvalPolicy: any, permissions: string } | undefined} */ approvalSettings
  /** @type {any} */ resumed
  /** @type {any} */ historyLoaded
  /** @type {any} */ quote
  /** @type {any} */ panel
  /** @type {any} */ editor
  /** @type {any} */ publishTimer
  /** @type {any} */ archiving
  /** @type {string | undefined} */ predictionTurnId
  /** @type {string | undefined} */ predictedPrompt

  constructor(thread) {
    this.thread = thread
    /** @type {Map<string, any>} */
    this.turns = new Map()
    this.approvals = new Map()
    this.attachments = new Map()
  }

  /** @param {{ name?: string | null, preview?: string }} metadata */
  updateTitle({ name, preview }) {
    const previous = title(this.thread)
    if (!this.thread.name?.trim() && name?.trim()) this.thread.name = name
    if (!this.thread.preview?.trim() && preview?.trim()) this.thread.preview = preview
    return title(this.thread) !== previous
  }

  get autoPermissions() {
    return this.approvalsReviewer === 'auto_review' || this.approvalsReviewer === 'guardian_subagent'
  }

  get latestTurn() {
    return [...this.turns.values()].at(-1)
  }

  get status() {
    return chatStatus(this.thread.status, this.latestTurn?.status, this.approvals.size > 0, this.activeTurn)
  }

  get activity() {
    if (this.status !== 'working') return undefined
    const items = this.turns.get(this.activeTurn)?.items
    const runningItems = [...(items?.values() ?? [])].filter((item) => item.status === 'inProgress')
    const running = runningItems.findLast((item) => item.type !== 'agentMessage')
    if (running?.activity) return running.activity
    if (running?.type === 'fileChange') return 'Editing files'
    if (running?.label) return `Using ${running.label}`
    if (runningItems.some((item) => item.type === 'agentMessage' && item.text)) return 'Writing a reply'
    const step = this.plan?.steps.find((entry) => entry.status === 'inProgress')
    return step?.step || 'Thinking'
  }

  get suggestion() {
    const turn = this.latestTurn
    if (this.activeTurn || turn?.status !== 'completed') return undefined
    if (turn.id === this.predictionTurnId && this.predictedPrompt) return this.predictedPrompt
    const reply = [...turn.items.values()].findLast((item) => item.type === 'agentMessage' && item.text)?.text
    if (!reply) return undefined
    if (this.mode === 'plan' && this.plan?.steps.length) return 'Review the plan for gaps.'
    const lastLine = reply.trim().split('\n').at(-1)
    return /(?:^|[.!?]\s+)(?:want me to|should i|would you like me to|do you want me to)\b[^?]*\?$/i.test(lastLine)
      ? 'Yes, go ahead.'
      : 'What should we do next?'
  }

  /** @param {string} profile */
  permissionSettings(profile, auto = false) {
    if (auto) {
      return /** @type {const} */ ({
        approvalsReviewer: 'auto_review',
        approvalPolicy: 'on-request',
        permissions: ':workspace',
      })
    }
    return /** @type {const} */ ({
      approvalsReviewer: 'user',
      approvalPolicy: this.defaultApprovalPolicy ?? 'on-request',
      permissions: profile,
    })
  }

  mergeTurns(turns, { history = false, prepend = false } = {}) {
    const first = new Map()
    for (const turn of turns) {
      const state = this.ensureTurn(turn.id)
      first.set(turn.id, state)
      if (!history || !state.status) {
        state.status = turn.status
        state.error = turn.error?.message
      }
      state.startedAt ??= turn.startedAt
      state.completedAt ??= turn.completedAt
      const earlierItems = new Map()
      for (const item of turn.items ?? []) {
        const view = itemView(item)
        if (!view) continue
        if (history) earlierItems.set(item.id, state.items.get(item.id) ?? view)
        else state.items.set(item.id, view)
      }
      if (history) state.items = new Map([...earlierItems, ...state.items])
    }
    if (prepend) this.turns = new Map([...first, ...this.turns])
  }

  ensureTurn(id) {
    if (!this.turns.has(id)) this.turns.set(id, { id, items: new Map() })
    return this.turns.get(id)
  }

  receive(method, params) {
    const { turnId, itemId, item, turn, delta } = params
    switch (method) {
      case 'thread/tokenUsage/updated':
        this.tokenUsage = params.tokenUsage
        return true
      case 'turn/started':
        this.activeTurn = turn.id
        this.predictionTurnId = undefined
        this.predictedPrompt = undefined
        this.plan = undefined
        this.error = undefined
        this.mergeTurns([turn])
        return true
      case 'turn/completed':
        if (this.activeTurn === turn.id) this.activeTurn = undefined
        this.mergeTurns([turn])
        this.error = turn.error?.message
        for (const [id, approval] of this.approvals) {
          if (approval.turnId === turn.id) this.approvals.delete(id)
        }
        return true
      case 'thread/prediction/updated':
        if (params.sourceTurnId !== this.predictionTurnId || this.activeTurn) return false
        if (params.result.type !== 'completed' || typeof params.result.text !== 'string') return false
        this.predictedPrompt = params.result.text.trim().slice(0, 500)
        return true
      case 'item/started':
      case 'item/completed': {
        /** @type {any} */
        const view = itemView(item)
        if (!view) return false
        if (view.type === 'agentMessage') view.status = method === 'item/started' ? 'inProgress' : 'completed'
        const items = this.ensureTurn(turnId).items
        const previous = items.get(item.id)
        if (view.type === 'commandExecution' && !view.text && previous?.text) view.text = previous.text
        items.set(item.id, view)
        return true
      }
      case 'item/agentMessage/delta':
      case 'item/commandExecution/outputDelta': {
        const items = this.ensureTurn(turnId).items
        const command = method === 'item/commandExecution/outputDelta'
        const view = items.get(itemId) ?? { id: itemId, type: command ? 'commandExecution' : 'agentMessage', text: '' }
        view.status ??= 'inProgress'
        view.text += delta
        if (command) view.text = view.text.slice(-MAX_OUTPUT)
        items.set(itemId, view)
        return true
      }
      case 'turn/plan/updated':
        this.plan = { explanation: params.explanation, steps: params.plan }
        return true
      case 'error':
        if (params.willRetry) return false
        this.error = params.error.message
        return true
      case 'serverRequest/resolved':
        this.approvals.delete(String(params.requestId))
        return true
      default:
        return false
    }
  }

  snapshot() {
    const status = this.status
    return {
      title: title(this.thread),
      cwd: this.thread.cwd,
      active: Boolean(this.activeTurn),
      status,
      statusLabel: statusLabels[status],
      activity: this.activity,
      suggestion: this.suggestion,
      busy: Boolean(this.busy),
      more: Boolean(this.cursor),
      error: this.error,
      contextUsage: this.tokenUsage?.modelContextWindow
        ? {
            input: this.tokenUsage.last.inputTokens,
            limit: this.tokenUsage.modelContextWindow,
          }
        : undefined,
      mode: this.mode === 'plan' ? 'Plan' : undefined,
      model: this.modelDisplayName ?? this.model ?? this.defaultModel ?? this.thread.model,
      effort: this.effort ?? this.defaultEffort ?? this.thread.reasoningEffort,
      permissionProfile: this.permissionProfile ?? this.defaultPermissionProfile,
      autoPermissions: this.autoPermissions,
      plan: this.plan,
      attachments: [...this.attachments].map(([id, item]) => ({ id, label: item.label })),
      approvals: [...this.approvals.values()],
      turns: [...this.turns.values()].map((turn) => ({
        ...turn,
        items: [...turn.items.values()].map(({ changes, ...item }) => item),
      })),
    }
  }
}

module.exports = { Session, title }
