# Notes for AI coding sessions

## Commands

- Install: `npm ci`
- Before saying something is done: `npm run check` (Biome, tsc, node tests)
- Fix formatting: `npm run format`
- Build the VSIX: `npm run package`
- Releasing and the Marketplace upload: follow `.claude/skills/release/SKILL.md`

## Rules

- Plain CommonJS JavaScript, no build step. Types come from JSDoc and are checked by `tsc` (`checkJs`). Add a JSDoc type where the checker cannot infer one; do not turn checks off.
- `src/` runs in the VS Code extension host. `media/` runs in the webview (browser) and talks to the extension only through `postMessage`.
- Only call Codex app server methods that exist in the schema (`codex app-server generate-json-schema --out <dir>`).
- `@types/vscode` must match `engines.vscode` in `package.json`. Bump them together.
- Never test against the user's real Codex chats. Use `scripts/fixture-app-server.cjs` in an isolated VS Code profile.
- Keep dev files out of the VSIX through `.vscodeignore`, and check the package contents before a release.
- Docs, comments, and commit messages are in plain, simple English. No em dashes.
- Commit messages use conventional commits: `feat: ...`, `fix(scope): ...`, `chore: ...`, `ci: ...`, `docs: ...`, lowercase after the colon.
- Before ending a session, close every test VS Code window and browser session you started.
