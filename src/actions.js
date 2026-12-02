const vscode = require('vscode');

async function showUsage(request) {
  const { rateLimits } = await request('account/rateLimits/read', {});
  const options = [rateLimits?.primary, rateLimits?.secondary].filter(Boolean).map(window => {
    const duration = window.windowDurationMins;
    const label = duration ? `${duration % 60 ? duration + ' min' : duration / 60 + ' h'} window` : 'Usage window';
    const detail = window.resetsAt ? `Resets ${new Date(window.resetsAt * 1000).toLocaleString()}` : undefined;
    return { label, description: `${Math.round(window.usedPercent)}% used`, detail };
  });
  if (options.length) await vscode.window.showQuickPick(options, { title: 'Codex usage' });
  else void vscode.window.showInformationMessage('Codex did not return usage limits for this account.');
}

async function showMcp(request, session) {
  const { data } = await request('mcpServerStatus/list', { threadId: session.resumed ? session.thread.id : undefined });
  const reload = { label: 'Reload MCP configuration', reload: true };
  const selected = await vscode.window.showQuickPick([reload, ...data.map(server => ({
    label: server.name, description: server.runtimeStatus ?? server.authStatus, server,
  }))], { title: 'Codex MCP servers' });
  if (selected?.reload) {
    await request('config/mcpServer/reload', {});
    void vscode.window.showInformationMessage('Codex reloaded its MCP configuration.');
  } else if (selected?.server) {
    const server = selected.server;
    const tools = Object.values(server.tools ?? {}).filter(Boolean).map(tool => ({
      label: tool.name, detail: tool.description,
    }));
    if (tools.length) await vscode.window.showQuickPick(tools, { title: `Tools from ${server.name}` });
    else void vscode.window.showInformationMessage(server.toolsError || `No tools reported by ${server.name}.`);
  }
}

async function showPlugins(request, cwd) {
  const { marketplaces } = await request('plugin/list', { cwds: [cwd] });
  const plugins = marketplaces.flatMap(marketplace => marketplace.plugins.map(plugin => ({
    label: plugin.interface?.displayName || plugin.name,
    description: [marketplace.name, plugin.installed ? 'Installed' : undefined].filter(Boolean).join(' · '),
    detail: plugin.interface?.shortDescription,
    marketplace, plugin,
  })));
  if (!plugins.length) {
    void vscode.window.showInformationMessage('Codex did not find any plugins in your configured marketplaces.');
    return;
  }
  const selected = await vscode.window.showQuickPick(plugins, { title: 'Codex plugins', matchOnDescription: true, matchOnDetail: true });
  if (!selected) return;
  const { plugin, marketplace } = selected;
  const action = plugin.installed ? 'Uninstall' : 'Install';
  const choice = await vscode.window.showInformationMessage(`${action} ${selected.label} from ${marketplace.name}?`,
    { modal: true }, action);
  if (choice !== action) return;
  if (plugin.installed) await request('plugin/uninstall', { pluginId: plugin.id });
  else await request('plugin/install', marketplace.path
    ? { marketplacePath: marketplace.path, pluginName: plugin.name }
    : { remoteMarketplaceName: marketplace.name, pluginName: plugin.name });
  void vscode.window.showInformationMessage(`${selected.label} ${plugin.installed ? 'uninstalled' : 'installed'}.`);
}

module.exports = { showMcp, showPlugins, showUsage };
