# Changelog

## 0.9.0 (3 December 2026)

- Use Session Manager in the sidebar to open chats in editor tabs.
- New installs can set up Codex and sign in with ChatGPT from a Get started tab. An existing Codex install and sign-in take you straight to chat.
- Removed automatic follow-up suggestions from the composer.

## 0.8.0 (3 December 2026)

- After a reply, press **Tab** or click the suggested follow-up to put it in the composer.
- The Session Manager shows color-coded status icons for working, waiting, completed, stopped, and failed chats.
- See what Codex is doing while a chat runs. Related shell commands collapse into one row, with the exact commands and output available when you expand it.

## 0.7.0 (3 December 2026)

- New chats get a short title from the first message. You can still rename them yourself.
- Select **Auto** under **Permissions** to let Codex review approval requests while working in the workspace sandbox.

## 0.6.0 (2 December 2026)

- Search chat history by message text, browse archived chats, and use `/find` to jump to a message in the open chat.
- See your account, plan and usage limits in the sidebar. Open the usage tab for daily token activity and a per-model breakdown.
- Group sessions, filter them, and rename or archive from each row.
- Select several chats and delete them at once, after a confirm that lists their names.
- Composer controls for model, reasoning, mode and permissions, plus Cmd+Option+C to focus chat.
- Quote or branch from a reply, run `/review`, and import more local Claude Code chats.

## 0.3.0 (2 December 2026)

- Paste or drop images directly into the composer.
- Run separate chats in the sidebar and editor tabs. Search, rename, archive, restore, and fork sessions.
- Review and edit plans before implementation. Preview changes side by side.
- Pick models and permission profiles, add editor context, and use slash commands for usage, MCP, plugins, and the terminal.

## 0.1.1 (2 December 2026)

- The display name is now **Codex for VS Code by Altivola**. The extension ID stays `altivola.codex-for-vscode`.

## 0.1.0 (2 December 2026)

First release of Altivola's independent VS Code extension for the Codex CLI.

- Open saved sessions from the sidebar and work in separate editor tabs.
- Stream replies, expand command output and file changes, and handle approvals in the chat.
- Stop a turn or steer it while Codex is working.
