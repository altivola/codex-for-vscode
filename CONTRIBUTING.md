# Contributing

Thanks for helping out.

1. Run `npm ci`, then open this folder in VS Code and start the **Extension Host** launch configuration (or launch VS Code with `--extensionDevelopmentPath="$PWD"`).
2. Make your change on a branch. Keep pull requests small and focused on one thing.
3. Run the same checks as CI before you push:

   ```sh
   npm run check
   ```

   `npm run format` fixes formatting and safe lint issues.
4. Test UI changes against the fake Codex server in `scripts/fixture-app-server.cjs`, not your real chats. The steps are in `.claude/skills/release/SKILL.md`.
5. Use conventional commit messages, for example `feat: add chat search` or `fix: keep sessions sorted`.
