---
name: release
description: Develop, test and ship a new version of Codex for VS Code by Altivola (this repo) until it is live on the VS Code Marketplace. Use when working on a feature in this extension, or when the user says "push", "deploy", "rilis", "gas sampe deployed", "publish ke marketplace", or asks why the Marketplace still shows an old version.
---

# Ship Codex for VS Code by Altivola

"Deployed" means all four of these are true: commit on `origin/main`, GitHub release with the VSIX, the user's own VS Code updated, and the public Marketplace listing on the new version. Do not stop at any earlier step.

The user often leaves while this runs. Keep going without asking, except for the Microsoft sign-in in step 7.

## 1. Develop

- Work in a worktree on a feature branch (`git worktree list`; e.g. `Personal/codex-for-vscode-<topic>`). The main checkout may hold someone else's uncommitted work: leave it alone. Remove the worktree and its branch once the work is merged.
- `npm ci`, then edit `src/` and `media/`. The extension talks to the Codex CLI app server over JSON-RPC (`src/rpc.js`). Only use methods the server really has: generate the schema with `codex app-server generate-json-schema --out <dir>` and check there.
- Bump `version` in `package.json` (and `package-lock.json`) once per release: minor for features, patch for fixes.
- Add tests to `test/` for logic you add.

## 2. Check

```sh
npm run check   # Biome lint and format, tsc type check (checkJs), node tests. Same as CI.
```

`npm run format` fixes formatting and safe lint issues. Fix type errors with a JSDoc type, never by turning checks off.

## 3. Smoke test in an isolated VS Code (never on real chats)

`scripts/fixture-app-server.cjs` is a fake Codex app server with two fixture chats, a group, usage numbers and an import candidate. Every `thread/delete` it receives is appended to `$FIXTURE_DIR/deleted.jsonl`, so delete flows can be checked without touching real sessions.

```sh
D=/private/tmp/altivola-smoke; rm -rf $D; mkdir -p $D/profile/User $D/workspace
npm run package
CODE='/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code'
env -u ELECTRON_RUN_AS_NODE "$CODE" --user-data-dir $D/profile --extensions-dir $D/extensions --install-extension codex-for-vscode-<version>.vsix
cat > $D/profile/User/settings.json <<EOF
{"codexForVscode.executable": "$PWD/scripts/fixture-app-server.cjs", "security.workspace.trust.enabled": false,
 "telemetry.telemetryLevel": "off", "workbench.startupEditor": "none", "window.dialogStyle": "custom"}
EOF
FIXTURE_DIR=$D env -u ELECTRON_RUN_AS_NODE '/Applications/Visual Studio Code.app/Contents/MacOS/Code' \
  --user-data-dir $D/profile --extensions-dir $D/extensions --remote-debugging-port=53506 $D/workspace
```

- Drive it with `agent-browser --session altivola-smoke --cdp 53506` (`snapshot -i`, click refs, `screenshot`). Look at the screenshots yourself.
- `window.dialogStyle: custom` makes confirm dialogs part of the page, so agent-browser can click them. Native macOS dialogs cannot be clicked.
- For delete: Cancel must leave `deleted.jsonl` empty; Confirm must list exactly the chosen ids.
- Close that VS Code window (kill the PID listening on 53506) when done.

## 4. Commit and push

- Identity: `jabbar-hafizh <jabbarworld1@gmail.com>` (set per repo if missing). No Claude co-author trailer, no "Generated with" footer.
- One conventional commit: `feat: ...`, `fix: ...`, `chore: ...`. Lowercase, plain English, no em dashes, says what changed for the user.
- Never commit `.agent-handoff.md`, `*.vsix` or `node_modules`.
- Push to main (the gh active account must be `jabbar-hafizh`; the default credential helper is the work account):

```sh
git -c credential.helper= -c credential.helper='!gh auth git-credential' push origin HEAD:main
```

Then watch CI for the pushed SHA: `gh run watch -R altivola/codex-for-vscode --exit-status $(gh run list -R altivola/codex-for-vscode -L 1 --json databaseId -q '.[0].databaseId')`. Fix and push again if it fails.

## 5. Package and GitHub release

- `npm run package` from the committed tree, then check the contents: only `extension/src`, `extension/media`, readme, license, package.json and `node_modules/` of runtime deps (markdown-it). If anything else shows up, fix `.vscodeignore`.

```sh
unzip -l codex-for-vscode-<version>.vsix | awk '{print $4}' | grep -v node_modules/
```

- Write the notes in `release-notes.md` (same style as `gh release view v0.6.0 -R altivola/codex-for-vscode`) and commit it with the version bump. Then push a tag; CI checks that the tag matches `package.json`, builds the VSIX and creates the GitHub release:

```sh
git tag v<version> && git -c credential.helper= -c credential.helper='!gh auth git-credential' push origin v<version>
gh run watch -R altivola/codex-for-vscode --exit-status <run id of the tag>
gh release download v<version> -R altivola/codex-for-vscode -p '*.vsix' -D /private/tmp/altivola-release
```

- Use the VSIX from the release for steps 6 and 7, so the user and the Marketplace get the exact file CI built.

## 6. Update the user's VS Code

```sh
env -u ELECTRON_RUN_AS_NODE '/Applications/Visual Studio Code.app/Contents/Resources/app/bin/code' \
  --install-extension codex-for-vscode-<version>.vsix --force
```

`code` is not on PATH; use the full path above. Tell the user to run **Developer: Reload Window**.

## 7. Marketplace (manual web upload)

There is no vsce token. Publishing goes through the web page under the user's **personal** Microsoft account (`jabbarworld1@gmail.com`, owner of publisher `altivola`). Their normal Brave profile is signed in to the **work** account, which gets "You do not have sufficient permission". Never use the work account.

1. Open the dedicated Brave profile **Altivola Marketplace** (`Profile 1`), which keeps the personal account signed in: `open -na "Brave Browser" --args --profile-directory="Profile 1" https://marketplace.visualstudio.com/manage/publishers/altivola`
2. If it is signed out, ask the user to sign in there with the personal account (and choose "Stay signed in") and wait. This is the only step that needs them.
3. Find the tab: `agent-browser --session canva-brave tab list | grep marketplace`, then `tab <id>`. Confirm the page text contains `jabbarworld1` before doing anything.
4. Row menu **More Actions...** → **Update** → `agent-browser upload "#file-upload" <abs path to vsix>` → check that the dialog shows the right file name → **Upload**. A CAPTCHA may appear; the user has to solve it.
5. The row shows `Verifying <version>`. Microsoft's verification took over 10 minutes for 0.6.0. Poll the public API until it reports the new version:

```sh
curl -s -X POST https://marketplace.visualstudio.com/_apis/public/gallery/extensionquery \
  -H 'Content-Type: application/json' -H 'Accept: application/json;api-version=3.0-preview.1' \
  -d '{"filters":[{"criteria":[{"filterType":7,"value":"altivola.codex-for-vscode"}]}],"flags":1}' \
  | python3 -c "import json,sys;print(json.load(sys.stdin)['results'][0]['extensions'][0]['versions'][0]['version'])"
```

6. If the dashboard shows a validation error instead, read it, fix, bump the patch version and repeat from step 4 of this skill.
7. Close the Marketplace tab you used.

## 8. Wrap up

- Update `.agent-handoff.md` (Status: done once the Marketplace shows the new version).
- Report: commit SHA, release link, Marketplace version, and what the smoke test covered.
