const vscode = require('vscode')

const dashboard = 'https://chatgpt.com/codex/settings/usage'

function usageWindows(snapshot) {
  return [snapshot?.primary, snapshot?.secondary]
    .filter((window) => Number.isFinite(window?.usedPercent))
    .map((window) => {
      const minutes = window.windowDurationMins
      const duration = minutes
        ? minutes % 60
          ? `${minutes}m`
          : minutes % 1440
            ? `${minutes / 60}h`
            : `${minutes / 1440}d`
        : ''
      return {
        duration,
        used: Math.round(window.usedPercent),
        reset: window.resetsAt ? new Date(window.resetsAt * 1000).toLocaleString() : undefined,
      }
    })
}

function usageLabel(window) {
  return window.duration ? `${window.duration} window` : 'Usage window'
}

function updateUsageBar(bar, snapshot) {
  const windows = usageWindows(snapshot)
  bar.text = '$(dashboard) Codex usage'
  if (windows.length)
    bar.text += ` ${windows.map((window) => `${window.duration ? `${window.duration} ` : ''}${window.used}%`).join(' · ')}`
  bar.tooltip = windows.length
    ? windows
        .map(
          (window) => `${usageLabel(window)}: ${window.used}% used${window.reset ? ` · Resets ${window.reset}` : ''}`,
        )
        .join('\n')
    : 'View Codex rate limits and reset times'
}

function showAccountSummary(view, extensionUri, account, snapshot, ready) {
  const assets = vscode.Uri.joinPath(extensionUri, 'media')
  view.options = { localResourceRoots: [assets], enableCommandUris: ['codexForVscode.usage'] }
  const style = view.asWebviewUri(vscode.Uri.joinPath(assets, 'usage.css'))
  const windows = usageWindows(snapshot)
  const identity =
    account?.email || (account?.type === 'apiKey' ? 'API key' : account?.type === 'chatgpt' ? 'ChatGPT' : undefined)
  view.html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.cspSource};">
    <link rel="stylesheet" href="${style}"><title>Account and usage</title></head>
    <body class="usage-summary">
    <div class="account-row"><span>${account?.email ? 'Email' : 'Account'}</span>
      <strong title="${escapeHtml(identity)}">${escapeHtml(identity || (ready ? 'Unavailable' : 'Loading…'))}</strong></div>
    ${account?.planType ? `<div class="account-row"><span>Plan</span><strong>${escapeHtml(account.planType)}</strong></div>` : ''}
    <div class="summary-windows">${
      windows
        .map((window) => {
          const label =
            window.duration === '5h'
              ? 'Session · 5 hours'
              : window.duration === '7d'
                ? 'Weekly · 7 days'
                : usageLabel(window)
          return `<div class="usage-window"><div><span>${escapeHtml(label)}</span><strong>${window.used}%</strong></div>
        <progress max="100" value="${Math.max(0, Math.min(window.used, 100))}" aria-label="${escapeHtml(label)}"></progress>
        ${window.reset ? `<small>Resets ${escapeHtml(window.reset)}</small>` : ''}</div>`
        })
        .join('') || `<p>${ready ? 'Usage limits are unavailable.' : 'Loading usage…'}</p>`
    }</div>
    <a href="command:codexForVscode.usage">Usage details</a>
    </body></html>`
}

let panel
let openVersion = 0

function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (char) =>
      ({
        '&': '&amp;',
        '<': '&lt;',
        '>': '&gt;',
        '"': '&quot;',
        "'": '&#39;',
      })[char],
  )
}

const number = (value) => (Number.isFinite(value) ? value.toLocaleString() : '—')

function renderUsage(view, assets, account, limits, activity, current) {
  const buckets = Object.values(limits?.rateLimitsByLimitId ?? {})
  if (!buckets.length && limits?.rateLimits) buckets.push(limits.rateLimits)
  const limitCards = buckets
    .flatMap((bucket) =>
      usageWindows(bucket).map(
        (window) => `
    <article class="limit">
      <h3>${escapeHtml(bucket.limitName || bucket.limitId || 'Codex')} · ${escapeHtml(usageLabel(window))}</h3>
      <strong>${escapeHtml(window.used)}% used</strong>
      <meter min="0" max="100" value="${Math.max(0, Math.min(window.used, 100))}" aria-label="Percent used"></meter>
      ${window.reset ? `<p>Resets ${escapeHtml(window.reset)}</p>` : ''}
    </article>`,
      ),
    )
    .join('')
  const credit = (limits?.rateLimitsByLimitId?.codex ?? limits?.rateLimits)?.credits
  const summary = activity?.summary
  const days = (activity?.dailyUsageBuckets ?? [])
    .slice()
    .sort((a, b) => b.startDate.localeCompare(a.startDate))
    .slice(0, 14)
  const chartMax = Math.max(1, ...days.map((day) => day.tokens))
  const dailyRows = days
    .map(
      (day) => `
    <tr><th scope="row">${escapeHtml(day.startDate)}</th><td><meter min="0" max="${chartMax}" value="${day.tokens}"
      aria-label="${escapeHtml(number(day.tokens))} tokens"></meter></td><td>${escapeHtml(number(day.tokens))}</td></tr>`,
    )
    .join('')
  const byModel = (current?.threadUsage?.groups ?? [])
    .map(
      (group) => `<tr>
    <th scope="row">${escapeHtml([group.model, group.reasoningEffort, group.speed].filter(Boolean).join(' · ') || 'Unknown model')}</th>
    <td>${escapeHtml(number(group.inputTokens))}</td><td>${escapeHtml(number(group.cachedInputTokens))}</td>
    <td>${escapeHtml(number(group.outputTokens))}</td></tr>`,
    )
    .join('')
  const style = view.asWebviewUri(vscode.Uri.joinPath(assets, 'usage.css'))
  view.html = `<!doctype html><html lang="en"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${view.cspSource};">
    <title>Codex Usage</title><link rel="stylesheet" href="${style}"></head><body>
    <header><div><h1>Codex usage</h1>
    <p>${escapeHtml([account?.email, account?.workspaceName, account?.planType].filter(Boolean).join(' · ') || 'Usage reported by your Codex account')}</p>
    </div><a href="${dashboard}">Open account dashboard</a></header>
    <section><h2>Plan limits</h2>
    <div class="limits">${limitCards || '<p>Account limits are unavailable.</p>'}</div>
    ${credit?.unlimited ? '<p>Credits: Unlimited</p>' : credit?.balance != null ? `<p>Credit balance: ${escapeHtml(credit.balance)}</p>` : ''}</section>
    <section><h2>Account activity</h2>
    ${
      summary
        ? `<dl><div><dt>Lifetime tokens</dt><dd>${escapeHtml(number(summary.lifetimeTokens))}</dd></div>
    <div><dt>Peak daily tokens</dt><dd>${escapeHtml(number(summary.peakDailyTokens))}</dd></div></dl>`
        : ''
    }
    ${
      dailyRows
        ? `<table><caption>Daily tokens, latest 14 days reported</caption><tbody>${dailyRows}</tbody></table>`
        : '<p>Daily token activity is unavailable.</p>'
    }</section>
    ${
      current
        ? `<section><h2>Current chat</h2>${
            byModel
              ? `<table><thead><tr><th>Model and settings</th>
      <th>Input</th><th>Cached input</th><th>Output</th></tr></thead><tbody>${byModel}</tbody></table>`
              : '<p>Model-level usage is unavailable for this chat.</p>'
          }</section>`
        : ''
    }</body></html>`
}

async function showUsage(request, update, extensionUri, threadId) {
  const version = ++openVersion
  const assets = vscode.Uri.joinPath(extensionUri, 'media')
  if (!panel) {
    panel = vscode.window.createWebviewPanel('codexForVscode.usage', 'Codex Usage', vscode.ViewColumn.Active, {
      localResourceRoots: [assets],
    })
    panel.onDidDispose(() => {
      panel = undefined
    })
  } else panel.reveal()
  const view = panel.webview
  view.html =
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Codex Usage</title></head><body><p>Loading Codex usage…</p></body></html>'
  const calls = [
    request('account/read', { refreshToken: false }),
    request('account/rateLimits/read', {}),
    request('account/usage/read', {}),
    threadId ? request('account/usage/read', { threadId }) : undefined,
  ]
  const results = await Promise.allSettled(calls)
  if (version !== openVersion || panel?.webview !== view) return
  const [account, limits, activity, current] = results.map((result) =>
    result.status === 'fulfilled' ? result.value : undefined,
  )
  if (limits) update(limits.rateLimitsByLimitId?.codex ?? limits.rateLimits)
  renderUsage(view, assets, account?.account, limits, activity, threadId ? (current ?? {}) : undefined)
}

module.exports = { showUsage, updateUsageBar, showAccountSummary }
