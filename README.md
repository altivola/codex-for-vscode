# Codex for VS Code by Altivola

A VS Code extension for working with local Codex sessions in editor tabs. It uses your Codex CLI installation, sign-in, and local session history.

## Getting started

1. Install a current [Codex CLI](https://developers.openai.com/codex/cli/) and sign in with `codex login`. The Codex binary bundled with the official VS Code extension also works when available.
2. Install from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=altivola.codex-for-vscode). You can also download the `.vsix` from [GitHub Releases](https://github.com/altivola/codex-for-vscode/releases/latest) and use **Extensions: Install from VSIX** in the Command Palette.
3. Open **Codex for VS Code** from the Activity Bar. Click **+** for a new session or select a saved session to open it in an editor tab.

Set **Codex for VS Code: Executable** to the absolute path to your Codex CLI if VS Code cannot find it. New sessions start in the active workspace folder. Saved sessions keep their original working directory.

Send an update with **Steer** while a reply is in progress, or click **Stop** to interrupt it. Expand command and file-change cards for details. The **Codex for VS Code** output channel shows connection errors.

## Development

Open this folder in desktop VS Code and run **Debug: Start Debugging** with the Extension Host launch configuration, or launch VS Code with `--extensionDevelopmentPath="$PWD"`.

Run `npm test` for local checks. Run `npm run package` to build a VSIX.

Altivola maintains this independent extension for OpenAI's Codex CLI.
