# Environment rename status

Base: 74ab7cf.

## Items
1. **Command** `plainwire.env.rename` "Rename Environment..." — Environments view: inline pencil, right-click (`1_env@3`), F2 when the view is focused (uses the selected environment; falls back to a quick pick). From the Command Palette it asks which environment.
2. **Validation** — `checkEnvRename` (`src/model/envEdit.ts`): empty, reserved (`__proto__` etc.), >80 chars, duplicate refused live in the input box; unchanged name is a no-op; vanished source env refused.
3. **environments.json** — `renameEnvironment` rebuilds the map with the key swapped in place: order and variables kept, input not mutated. File re-read before write; a parse error refuses and leaves the file untouched (existing `writeEnvFile` guard).
4. **Active env follows** — if the renamed env was active, `setActive(new)` (status bar + `onDidChange`). In-memory captured values move to the new name (`EnvManager.renameCaptured`).
5. **.env.<name>** — if `.env.<old slug>` exists and the slug changes: prompt "Rename to .env.<new>" / Keep. `EnvManager.renameDotenv` validates both names, `assertSafeTarget` on both, never overwrites; if the target already exists the user is warned and nothing moves.
6. **Open editors** — request/load panels listen to `env.onDidChange`, so the env label refreshes via `setActive` / `writeEnvFile` notifications (tested: event fires).

Not done: cookies stored per environment in SecretStorage stay under the old name (a renamed env starts with an empty jar).

## Counts
- vitest: 1246 passed (was 1239; +7 in `test/env-rename.test.ts`). The 7 unhandled Monaco CancellationError reports from `webview-clipboard.test.ts` also occur at 74ab7cf.
- tsc, eslint, `npm run smoke` (49 commands): clean.

## VSIX
`plainwire-0.1.0.vsix` (40 files, 2.22 MB), sha256 prefix `c6297dc4c50877b5`. Isolated install (`code --user-data-dir /tmp/pw-iso-Zmaq/ud --extensions-dir /tmp/pw-iso-Zmaq/ext`) → installed package.json and dist/extension.js contain `plainwire.env.rename`.

## Retest
1. Environments view, hover `staging` → pencil → `prod` → refused "already exists"; empty → "Name is required".
2. Rename active `staging` → `qa`: tree keeps position, status bar shows `qa`, open request tab's env label shows `qa`, `environments.json` key renamed with same vars.
3. With `.env.staging` present: prompt → Rename → `.env.qa`, `{{SECRET}}` still resolves. Repeat with Keep → file untouched.
4. Create `.env.live` first, rename `prod` → `live`: warning, neither file changes.
5. Select an environment, press F2 → same flow.
