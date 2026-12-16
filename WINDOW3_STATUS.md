# Window 3: COMPLETE (resume run Wed 2026-12-16, about 13:00-13:52 PKT)

The early run (05:33-05:42 PKT) finished items 1-2, scripting and pm.* conversion; that report is kept below. The 09:25 resume never fired. This resume did the rest of the Window 3 list. All of it is committed locally. Nothing was pushed or published, and no commit has a Claude trailer.

## Model
- claude-opus-5-5, solo. 0 subagents, no swarm, no Codex.
- MCP check (look only, nothing changed): this session's tool list still included claude.ai Claude Docs and Figma tools. None of them were called. Only the global `typesafe` server was expected, so Shuraim may want to check that those two really are disabled for this project. I did not disable or re-enable anything.

## Resume items

| # | Item | Status | Commit |
| --- | --- | --- | --- |
| 1 | FIRM: Go CLI `plainwire mcp` | DONE | `a9fca57` |
| 2 | Pre-run chaining with conditions and Clear Cookies | DONE (GUI not checked by hand) | `bfa834b` |
| 3 | Script logs in the response panel, runner and HTML report | DONE (GUI not checked by hand) | `138d3ca` |
| 4a | Parked: MCP cookie jar | DONE (extension MCP) | `17e32c9` |
| 4b | Parked: streaming protocols over MCP | NOT DONE (gap, see below) | |
| 4c | Parked: GraphQL builder improvements | NOT DONE (see the Window 4 status / resume) | |

### 1. `plainwire mcp` (Go)
- New package `cli/internal/mcp`. It speaks stdio JSON-RPC 2.0, accepts protocol versions 2025-06-18, 2025-03-26 and 2024-11-05, and uses no SDK dependency.
- Tools: `list_requests`, `get_environments`, `run_request`, `run_collection`.
  - There is no `import` tool, because there is no Go importer. Calling `import` returns a clear error.
- Host gate: `runner.NewStrictHostPolicy` applies the extension rule. localhost, 127.0.0.1 and [::1] are always allowed; any other origin must be in `.plainwire/mcp.json` `allowedHosts` or passed with `--allow-host`. An empty list does not mean "any host". The gate runs on the first URL, on every redirect hop and on OAuth2 token URLs, through the existing `httpx.CheckHost`.
- Masking:
  - Values registered as secrets: every `.env*` value, environment values with secret-looking names, literal and resolved auth values, and sensitive header values.
  - The final JSON text of every result is redacted, errors included.
  - Sensitive response headers are masked by name.
  - The body is capped at 64 KB, and binary bodies are not shown.
- Paths: everything is confined to the requests folder after resolving symlinks, and environments.json is refused.
- Flags: `--workspace`, `--requests-folder` (must stay inside the workspace), `--env`, `--allow-host`, `--timeout`.
- Tests: `cli/internal/mcp/mcp_test.go` (8) and `TestMcpCommandServesStdio`. They cover the tools, environment masking, a secret echoed back in the body being masked, refusal of non-loopback hosts, the allowlist from mcp.json, the gate on a redirect hop, path and symlink escapes, redacted errors, and JSON-RPC framing (including that notifications get no reply).
- Honest limits:
  - Scripts and pre-run requests are not run by the Go CLI (the existing `ScriptsSkippedWarning` still applies).
  - The CLI masks with `****`; the extension uses `<masked>`.
  - The Go `plainwire mcp` has no cookie jar.

### 2. Pre-run requests
- Code: `src/prerun/prerun.ts` (format and conditions), `src/prerun/load.ts` (loader confined to the requests folder), and a pre-run phase in `executeRequest` in `src/auth/execute.ts`.
- Conditions: always, once, everyMins, varEquals, varEmpty, plus `clearCookies`.
- Callers wired up: the editor (state lasts for the session), the runner (state lasts for the run and spans all iterations), and the extension MCP server (each call gets its own state, and the gated sender is used).
- Host confirmation covers pre-run requests in the editor and in the runner's up-front prompt, and they are re-checked by `beforeSend`. All steps are checked, including ones a condition may skip.
- Decisions:
  - A step that cannot be sent stops the main request.
  - A non-2xx status in a step does not stop it.
  - Nested preRun is not followed.
  - Streaming requests cannot be steps.
- UI:
  - New Pre-run tab with a request path box that suggests existing requests, a condition select with minutes / variable / value fields, and an "incomplete, not saved" marker (incomplete rows are kept as drafts and are not written to the file).
  - Clear cookies checkbox.
  - A one-line summary in the response bar and in the runner message.
- Docs: docs/PRERUN.md, README, CHANGELOG.
- Tests:
  - `test/prerun.test.ts`: format, each condition, chaining, once, everyMins, varEmpty, varEquals, cookie clearing, stop on failure, no recursion, loader confinement, the runner `beforeSend` gate on steps, once across iterations, and the MCP host gate on steps.
  - `test/webview-prerun.test.ts`: happy-dom tests for the tab and the summary.
- The Go CLI does NOT run pre-run requests. This is documented.

### 3. Script logs
- `RunResult.scriptLogs` is shown on each runner row (collapsible), in the HTML report (collapsible), in a response **Logs** tab that only appears when there are logs, and in MCP `run_request` (together with the `preRun` report).
- Logs are escaped and redacted.
- Tests: `test/script-logs-view.test.ts`.

### 4a. MCP cookie jar
- `PlainwireTools.cookieJar` lives in memory for the server process. Values are registered as secrets whenever the jar changes. `preRun.clearCookies` empties it.
- Test in `test/prerun.test.ts`.

## Counts (whole Window 3)
- **TS tests:** 971 / 69 files at the start of the window, 1003 / 73 after items 1-2, and **1022 / 76 files** now, all passing. `tsc --noEmit` and `eslint src` are clean.
- **Go tests (top-level):** 123, then 124, now **133**. `go vet` is clean.
- **VSIX:** 1,826,317 bytes, then 1,836,128, now **1,843,647 bytes** (`plainwire-0.1.0.vsix`).
  - Isolated install was OK and installed `shuraim.plainwire-0.1.0`: `D=$(mktemp -d); code --user-data-dir $D/u --extensions-dir $D/e --install-extension plainwire-0.1.0.vsix`. The bundle contains the pre-run code.

## Gaps and FAILs
- No FAILs.
- Streaming protocols (WS, SSE, Socket.IO, gRPC) are still not available over MCP, in either the extension or the Go CLI.
- The Go CLI does not run scripts or pre-run requests, and `plainwire mcp` has no cookie jar.
- GraphQL builder improvements were not started.

## GUI not checked by hand (retest steps)
1. **Pre-run tab.** Open a request and go to the Pre-run tab. Click "+ Add pre-run request", pick `auth/login.json` (it should be suggested), and choose "When variable is empty" with `token`. Send it: the login runs first, and the response bar shows "pre-run: ran auth/login.json (200)". Send again: it should show "skipped ... ({{token}} is set)". Also try "Run every X minutes" with 1, then "Run only once", then tick Clear cookies and check that the Cookies view empties.
2. **Runner.** Run a folder that contains that request. A login on a new host should be asked about up front, and the row message should show the pre-run summary.
3. **Logs tab.** Add `console.log('hi')` to a script and send. A Logs (1) tab should appear in the response. In the runner the row should have "Script logs (1)", and the exported HTML report should show it too.
4. **Go MCP.** Build the CLI, then run `printf '{"jsonrpc":"2.0","id":1,"method":"tools/list"}\n' | plainwire mcp --workspace <repo>`. Then point an MCP client at `plainwire mcp --workspace <repo>`.
5. **Earlier items still not checked by hand:** the Scripts tab, and script checks in the Tests view and in the runner.

## Sign-in
The Claude sign-in on this PC ends between 2026-12-22 and 2026-12-25. Shuraim needs to renew it before then. It was not renewed here.

---

# Earlier report (05:33-05:42 PKT, items 1-2 of the original list)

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
