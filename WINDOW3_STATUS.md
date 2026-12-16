# Window 3 build: items 1 and 2 DONE. Items 3, 4 and 5 NOT STARTED (stopped to stay inside the usage budget).

Wed 2026-12-16, started about 05:33 PKT and stopped about 05:42 PKT. All work is committed locally. Nothing was pushed or published, and no commit has a Claude trailer.

## Model split
- **Coordinator: claude-opus-5-5, solo.** It wrote all of the design, code, tests and docs, and did the scripting-sandbox security review itself (not delegated).
- **Sonnet subagents: 0.** No swarm.

## Items

| # | Item | Status | Commits |
| --- | --- | --- | --- |
| 1 | Scripting engine (`pw.*`, sandbox, timeout, redaction, runner/editor/MCP integration, Scripts tab) | DONE (Scripts tab not checked by hand in the GUI) | `d5cbb71` (sandbox and isolation tests), `ed09a03` (format, send pipeline, Go CLI warning), `3f576c2` (Scripts tab, docs) |
| 2 | Convert Postman `pm.*` scripts and report what cannot be converted | DONE | `c4acf73` |
| 3 | Pre-run chaining UI with conditions and Clear Cookies | NOT STARTED | |
| 4 | Go CLI `plainwire mcp` (FIRM) | NOT STARTED | |
| 5 | Parked items (MCP cookie jar and streaming, GraphQL builder improvements, WINDOW2 parked items) | NOT STARTED | |

### Item 1 notes
- **Module:** `src/script/sandbox.ts`, built on `node:vm`. No new dependency.
- **Isolation, honestly:** `vm` is NOT a security boundary. How it is mitigated:
  - No host object enters the context. Data goes in as one JSON string and comes out as one JSON string, and the whole `pw` API is defined inside the context.
  - Code generation is off (no eval, no `new Function`, no wasm). `import()` is refused by a static check.
  - Intrinsics are frozen.
  - `microtaskMode: 'afterEvaluate'` plus the timeout stops both sync loops and promise-job loops.
  - All of this is written up in docs/SCRIPTING.md and the README.
- **Tests (`test/script-sandbox.test.ts`):**
  - Escape attempts are blocked: require, process, globalThis.process, `import()`, `pw.constructor.constructor`, `pw.test.constructor`, `this.constructor`, the error-constructor route, eval, `new Function`, fetch, setTimeout, WebAssembly.
  - Host globals are absent.
  - Poisoned intrinsics cannot forge the result.
  - The timeout stops a sync loop and a promise loop.
  - An oversized script is refused.
- **Known limitation, tested:** a floating rejected promise inside a script reaches the host's `unhandledRejection` handler. It is only logged and does not fail the script.
- **Pre-script error (decision):** the send is stopped and the error is shown as "Pre-request script failed: ... Nothing was sent." This matches how unresolved variables are handled.
- **Post-script error:** it becomes a failed `post-request script` check, and the response is still shown.
- **Variables:** `set` writes to the session or captured store (memory only), never to env files. Values under secret-looking names are registered with the redactor. Logs, test names and errors are redacted (`test/script-execute.test.ts`).
- **Where scripts run:** the editor, the collection runner and MCP `send` all go through `executeRequest`, so scripts run in all three. MCP still applies its host gate before sending.
- **Go CLI:** it has no JS engine. Scripts are NOT run, and the result carries `ScriptsSkippedWarning`. Adding goja would be a new dependency, so that is deferred.

### Item 2 notes
- Module: `src/importers/pmScript.ts`.
- Test scripts made only of simple assertions still become `expect` checks. Every other pre-request or test script is renamed from `pm.*` to `pw.*` and stored in `scripts.pre` or `scripts.post`.
- Unsupported APIs are listed per request in the import warnings: sendRequest, cookies, iterationData, execution/setNextRequest, require, libraries, timers, legacy tests[]/responseBody, unknown pm.*, and `pm.response.to.be.X` matchers other than status and header.
- **Behaviour change:** scripts with leftover statements used to be partly converted into `expect`. They are now kept whole as a script. Tests in `real-importers` and `realistic-import` were updated to this contract, and the new assertions are just as strict: they check for the pw script and that no `pm.` remains.
- Thunder importer scripts are not touched (still reported as not supported).

## Counts
- **TS tests:** 971 (69 files) before, 1003 (73 files) after, all passing. `tsc --noEmit` and eslint `src` are clean.
- **Go tests:** 123 top-level before, 124 after (`TestHasScripts`). `go vet` is clean.
- **VSIX:** `plainwire-0.1.0.vsix` was 1,826,317 bytes and is now **1,836,128 bytes**. Isolated install was OK (`code --user-data-dir $D/u --extensions-dir $D/e --install-extension plainwire-0.1.0.vsix` installed `shuraim.plainwire-0.1.0`), and the bundle contains the sandbox.

## Honest gaps and FAILs
- No FAILs.
- Script `console.log` output (`ExecuteResult.scriptLogs`) is returned by the pipeline but not yet shown in the editor's response panel or the runner report. Script *test* results are shown, as checks.
- `pw.request` is read-only. There is no `pw.request.headers.add`; change requests through `{{vars}}`.
- There is no `pw.sendRequest` or cookies API in scripts, by design (no network access).

## GUI not checked by hand
- The Scripts tab (it is covered by the happy-dom harness in `test/webview-scripts.test.ts`).
- Script checks in the response Tests view and in the runner.

## RESUME POINT (09:25 PKT continuation / Window 4), in this order
1. **Item 4, FIRM: Go CLI `plainwire mcp`.** Provide the tool set, without import if there is no Go importer. Use the same host gate and secret masking as `src/mcp/*`.
2. **Item 3: pre-run chaining UI.** Conditions: Run Always / Only Once / Every X Mins / When Variable Is Value / Empty, plus Clear Cookies. Build on the capture chaining in `src/assert/capture.ts` and `src/auth/execute.ts`. Add tests for each condition, cookie clearing, and the webview harness.
3. Small item 1 follow-ups: show `scriptLogs` in the response panel and in the runner and HTML report.
4. Item 5 parked items, in order: MCP cookie jar and streaming; GraphQL builder improvements (auto-declare variables, keep comments, aliases and fragments, save the schema path).

## Note
The Claude sign-in on this PC ends between 2026-12-22 and 2026-12-25. Shuraim needs to renew it before then.
