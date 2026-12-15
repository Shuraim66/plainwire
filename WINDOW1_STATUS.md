# Window 1 overnight build: items 1 to 9 DONE, GUI not hand-tested

Date: Wed 2026-12-16. The window ran from 04:27 to about 04:55 PKT and ended well before the 06:30 park time. Everything is committed locally, with one commit per item. Nothing was pushed or published. No commit has a co-author or Claude attribution trailer.

There is no display here, so nothing was checked in a real VS Code window. All webview behaviour is covered by happy-dom harness tests. The clipboard tests run the real Monaco editor inside happy-dom. The manual checks for Shuraim are at the end.

## Model split

- **Coordinator: claude-opus-5-5.** It did the architecture, every TypeScript, webview and CSS change, the Go dynamic-variable work, the review and integration of the Go port, the tests, the docs and this file.
- **Sonnet subagents: 1 in total**, never more than one at a time. It ported the decided load-profile spec to the Go CLI (`cli/internal/load/profile.go`, `Run` scheduling, flags, Go tests) against golden cases the coordinator wrote first. The coordinator then read the diff and reran the tests.

## Items

| # | Item | Status | Commit(s) |
| --- | --- | --- | --- |
| 1 | Paste / Copy / Cut in Monaco (P1) | DONE (GUI unverified) | `03fa21c` |
| 2 | Layout to spec | DONE, with one gap (sidebar, see below) | `a8ad234` |
| 3 | Load panel "null"/"nullnull" | DONE | `5031e2c` |
| 4 | Copy as cURL per protocol | DONE | `1f9c0c2` |
| 5 | gRPC UX | DONE | `390fceb`, `5bae301` |
| 6 | Load profiles, caps, p95 gate, CLI parity | DONE | `dcd52b9` |
| 7 | Dynamic variables | DONE | `c2bdb00`, `c99b043` |
| 8 | Activity / history view | DONE | `7596289` |
| 9 | Re-import "-2" warning | DONE | `5d3f5c3` |
| Docs | README, CHANGELOG, COMPARISON, LOAD.md, VARIABLES.md | DONE | `49faaa3` (plus the docs in `c2bdb00`) |

### 1. Paste / Copy / Cut

**Root cause, from the code.** `monacoLite.ts` bundled Monaco's `contrib/clipboard`. Its Paste action uses `navigator.clipboard.readText()` or `document.execCommand('paste')`, and a VS Code webview iframe refuses both. That explains why right-click Paste was dead.

**Fix.** New `src/webview/clipboard.ts`, attached in `bodyEditor.create()`. Every Monaco instance is created there: the body, the GraphQL query and variables, the gRPC message and the WebSocket/Socket.IO message.
- Cut, Copy and Paste are editor actions with keybindings (Ctrl/Cmd+X/C/V, Ctrl/Cmd+Shift+V, Shift+Insert/Delete, Ctrl+Insert) and entries in the context menu.
- They round-trip through the host: the webview sends `clipboardRead`, `editorPanel.ts` calls `vscode.env.clipboard.readText()` and replies with `clipboardText`. Copy and cut use the existing `copy` message, which calls `writeText`.
- Text is inserted with `executeEdits` across all selections, between undo stops, so a paste is one undo step.
- Copy with an empty selection copies the whole line, as Monaco does.
- **No double paste.** A native paste, copy or cut event within 1 s after a host operation of the same kind is cancelled. A host paste that resolves after a native paste for the same key press is skipped.
- **Native fallback is kept.** A native paste with no host operation goes to Monaco unchanged. If the bridge fails, `navigator.clipboard` is tried.
- Monaco's `contrib/clipboard` is no longer bundled.

**Tests** (`test/webview-clipboard.test.ts`, 10 tests, real Monaco in happy-dom):
- the actions are registered;
- a multi-line paste replaces the selection, and undo reverts it in one step;
- a paste at a cursor;
- copy and cut (cut undoes in one step);
- whole-line copy;
- native-paste dedupe in both orders, and the native fallback;
- several editor instances;
- the `editor.js` message round-trip (`clipboardRead` → `clipboardText`, and `copy`).

### 2. Layout
- **Row 1:** Protocol | Method (or the gRPC method dropdown) | URL | Send/Connect/Invoke. There is one primary button. The URL is the only control that grows; protocol is 92 px and method 78 px, fixed.
- **Row 2:** environment button (name truncated with an ellipsis, full name in the tooltip), then Save, Copy as cURL, Snippets and Load Test, then a ⋯ overflow menu that lists every action plus Cookies and Open request file. The file path is small, muted and right-aligned, truncated from the left, with the full path in the tooltip.
- **Row 3:** the tabs.
- Each row is a `nowrap` flex row and buttons never wrap. The request section is a CSS container, and container queries move actions into the overflow menu as it narrows: Load Test below 560 px, Snippets and the file path below 470 px, Copy as cURL below 390 px.
- **Response is always on the right**, at any width (it used to stack below 1100 px). The splitter still works.
- Load Test is new in the editor; it opens the existing panel for this request.
- **Tests** (`test/webview-layout.test.ts`, 8): DOM order of rows 1 and 2, the overflow menu content and actions, the env tooltip and ellipsis rules, nowrap and flex rules, the container-query collapse order and the classes on each button, the side layout, and the file-path rules. happy-dom has no layout engine, so narrow widths are checked on the CSS rules and classes, not on pixels.
- **Gap: sidebar dead space.** Nothing changed for "Requests and Environments adjacent, sized to content". VS Code tree views fill their container, and there is no API to size a view to its content. A third view (Activity, item 8) now sits in the same container, which uses the space. Shuraim should look at it.
- Docs tab: there is none in this codebase, so there was nothing to polish.

### 3. Load panel null
- **Root cause:** `app.replaceChildren(..., status, chartBox, extra)` with `null` arguments. The DOM turns `null` into a text node that reads "null".
- **Fix:** filter out the absent parts. The same bug was in the WebSocket/SSE Settings tab (`out.append(..., null)`), found by the new test, and is fixed too.
- **Regression test** (`test/webview-no-null.test.ts`): no "null" or "undefined" text node in the load panel before init or before a run, nor in the request editor for each of the 6 protocols × every tab.

### 4. Copy as cURL
- GraphQL already produced `POST` with JSON `{"query","variables"}`, Content-Type and auth (`{{TOKEN}}` stays unresolved, the same masking rule as HTTP). It is now covered by tests. SSE keeps `curl -N`. HTTP is unchanged.
- WebSocket, Socket.IO and gRPC:
  - Tree items get a per-protocol `contextValue` (`request`, `request.sse`, `request.ws`, `request.sio`, `request.grpc`). The tree menu offers Copy as cURL and Copy as Snippet only for `request` and `request.sse`. Send still applies to all of them.
  - The editor's Row 2 and overflow menu hide both actions for these protocols.
  - From the command palette, `toCurl` still refuses them with a clear error.
- **Tests:** `test/curl-protocols.test.ts`, 16.

### 5. gRPC UX
- **Method dropdown in Row 1:** methods are grouped by service, and client and bidi streaming methods are disabled with a reason. The list ends with "↻ Refresh methods".
- **Auto-load** when a request opens, when the URL, proto files or import paths change, and when a request is switched to gRPC. It waits 600 ms, and a guard stops it from reloading the same target.
- **Auto-load never prompts.** For an untrusted host the extension answers `needsConfirm`, and the status line says "Press Refresh". A manual Refresh asks for host confirmation as before.
- **Refresh works in any state:** after an error, DEADLINE_EXCEEDED included, and while loading. Each request has a sequence number, so a newer one supersedes an older one and stale replies are ignored. The host handler is now wrapped in try/catch and always answers, so the UI can no longer stay stuck on "Loading...".
- Proto files, import paths and the manual Service/Method fields moved into a collapsible **Service definition** section. It opens by itself when proto files are set or loading failed. The proto-file flow is unchanged.
- **Tests:** `test/webview-grpc.test.ts`, 8, with a mocked host. The reflection library tests against the local gRPC server (`test/grpc.test.ts`) still pass. The host-side `grpcDescribe` change (auto, seq, try/catch) has no direct test, because it needs the `vscode` API.

### 6. Load profiles
- **Shared pure module** `src/load/profile.ts`, mirrored in `cli/internal/load/profile.go`, with golden cases in `test/fixtures/parity/load.json`:
  - Fixed, Ramp up (ramp-up / hold / ramp-down) and Spike and Peak, as stage shapes with a base VU count (default 10% of the peak);
  - `vusAt`, the full validation with the CLI's messages, `evaluateThreshold` and `highLoadWarning`.
- **Engine (TS and Go):**
  - starts as many VUs as the profile's maximum; a VU above the current target waits;
  - iterations mode (fixed profile only, with the duration as the time limit);
  - think time;
  - per-request stats (total, req/s, avg, min, max, p90, p95, p99, error %);
  - p90 in every latency summary;
  - the threshold verdict in the report;
  - live samples every 1 s now also carry avg, min, max, p90, p99 and the target VU count.
- **Caps:** 1,000 VUs (was 100), 1,000 req/s, 10 minutes and 1,000,000 requests. Above 100 VUs:
  - the panel shows a warning box and **always** asks for a modal confirmation, loopback included;
  - the CLI prints the warning to stderr.

  The host gate for non-loopback hosts is unchanged in both.
- **Panel:**
  - a profile selector with per-profile fields, a Duration/Iterations switch, think time, rate cap and an optional p95 threshold;
  - validation is done by the extension, the same code as the CLI, on every change;
  - live cards (total requests, req/s, avg response, error rate, VUs live/target);
  - a chart metric dropdown (Avg, Min, Max, 99th, 95th, 90th);
  - a report with a PASS/FAIL card and line, and a per-request table.
- **CLI:** `--profile`, `--ramp-up`, `--ramp-down`, `--base-vus`, `--iterations`, `--think-time` and `--threshold-p95`. A threshold FAIL exits with ExitFailed (1), like errors. The table output has p90, a per-request table and a threshold line.
- **Tests:**
  - TS: `test/load-profile.test.ts` (golden cases), 6 new engine tests in `test/load.test.ts` against a local server (ramp follows the schedule, exactly N iterations, think time, per-request table, threshold pass/fail, invalid profile), `test/webview-load.test.ts` (form, profile fields, iterations, high-load warning, metric dropdown, cards, PASS/FAIL, per-request table) and `test/load-panel.test.ts`.
  - Go: parity, profile and app tests.
- **Known small difference:** the CLI counts only fully completed iterations in `iterations`, while the extension counts iterations in which a request reached the network. The difference only shows on a run that is stopped.

### 7. Dynamic variables
- `{{$uuid}}`, `{{$guid}}` (alias), `{{$timestamp}}` (Unix seconds), `{{$randomInt}}` (0 to 1000), `{{$vu}}` and `{{$iteration}}`. Each is evaluated fresh for every occurrence.
- They are turned on by a marker map (`DYNAMIC_VARS` / `model.DynamicVars`), which every send path includes:
  - in the extension, `EnvManager.fileVarMaps()` (editor sends, runner, load panel);
  - in the CLI, `loadVars` (`run` and `load`);
  - in load runs, always.
- Exports (Copy as cURL, snippets) do not include the marker, so they keep `{{$uuid}}` as text, like every other variable.
- A user variable with the same name wins.
- An unknown `{{$name}}` is an unresolved variable and blocks the send, the same behaviour as before.
- The editor shows dynamic names as resolved, and they are never listed as path params.
- In a load run, `$vu` is 1..N and `$iteration` is 1, 2, ... per VU. Outside a load run both are 1 (documented).
- **Tests:**
  - TS `test/dynamic-vars.test.ts`, 19: golden formats, unknown names, user wins, 500 unique UUIDs, timestamp freshness, randomInt range, exports keep the text, URL/header/body/auth each resolve fresh, editor resolution, and a load run where `Idempotency-Key: {{$uuid}}` gives 30 unique keys, VUs are 1..3 and iterations count 1..n per VU.
  - Go: `internal/model/dynamic_test.go` (same golden cases) and `internal/load/dynamic_test.go` (the same load-run check).
- **Gap:** in the collection runner with data iterations, `{{$iteration}}` is 1 and not the data row number. Parked for Window 2.

### 8. Activity view
- New sidebar view **Activity**, under Requests and Environments.
  - **Content:** every send from a request editor, newest first. It is persisted per workspace (`workspaceState`, at most 200). Each entry stores the workspace-relative file, method, the URL already redacted by the session redactor, status, time and environment.
  - **Filter:** a title button opens an input box. Terms are matched together: free text, `status:5xx`, `status:404`, `method:post`, `env:...` and `error`. The filter is shown in the view description, and there are Clear filter and Clear (with confirmation) buttons.
  - **Click:** re-opens the request editor. If the file is gone, a warning names the file and the past request. A stored path never resolves outside the workspace.
- **Tests:** `test/activity.test.ts`, 6. The activation smoke test registers 42 of 42 commands.
- **Not covered:** collection-runner and load sends are not recorded, only editor sends. Streams (WS/SSE/gRPC) are not recorded either.

### 9. Re-import warning
- When the import dry-run would rename a collection or environment to "-2", a modal "Already imported?" appears before the preview. It lists up to five names, says nothing is overwritten and explains how to replace instead. Cancel writes nothing.
- **Tests:** 2 new tests in `test/import-preview.test.ts` (first import has no warning; the second import names `pets-api-2` and `dev-2`).

## Counts

| | Before (9b06430) | After |
| --- | --- | --- |
| TS tests (vitest) | 813 in 55 files | **930 in 64 files**, all passing |
| Go tests (top-level `--- PASS`) | 114 | **122**, all packages ok |
| typecheck / lint / go vet | clean | clean |
| `npm run smoke` | ok | ok (42 of 42 commands) |
| VSIX | 1,650,336 bytes | **1,652,261 bytes** (1.58 MB, 39 files) |

No new dependencies were added (TS or Go).

## VSIX and install

- `plainwire-0.1.0.vsix`: 1,652,261 bytes, built by `npm run package`.
- **Isolated install check:**
  - The command was `code --user-data-dir <tmp>/ud --extensions-dir <tmp>/ext --install-extension plainwire-0.1.0.vsix`, and it succeeded.
  - `--list-extensions --show-versions` shows `shuraim.plainwire@0.1.0`.
  - The installed package has the views `plainwire.requests`, `plainwire.environments` and `plainwire.activity`, and 42 commands.
  - The installed `dist/bodyEditor.js` contains the clipboard bridge, and `media/editor.js` contains `clipboardRead`.
- **For Shuraim:** `code --install-extension /home/alpha/products/vscode-api-client/plainwire-0.1.0.vsix --force`, then reload the window.

## Not verified here (needs a real VS Code window)

1. **Paste** in the body editor, the GraphQL query and variables editors, and the gRPC and WebSocket message editors. Check Ctrl+V, Ctrl+Shift+V and right-click Paste, with multi-line text replacing a selection, and that Ctrl+Z undoes it in one step. Also check that one Ctrl+V pastes **once**: the dedupe assumes VS Code's own paste dispatch reaches the webview within 1 s. Then check Copy and Cut back to another app.
2. **Layout** at full and narrow editor widths:
   - nothing wraps, and the URL keeps its width;
   - actions collapse into ⋯;
   - a long environment name is truncated with a tooltip;
   - the response stays on the right.

   Also check how the sidebar spacing looks with the new Activity view.
3. **gRPC:**
   - opening a gRPC request against the local server fills the dropdown;
   - the DEADLINE_EXCEEDED → Refresh flow;
   - a non-loopback host shows "Press Refresh" and does not show a prompt on its own.
4. **Load panel:**
   - the profile forms;
   - a 150 VU run asks for confirmation even on localhost;
   - the live chart metric dropdown;
   - PASS/FAIL and the per-request table.
5. **Activity view:** send a few requests, filter with `status:5xx`, then click an entry.

## Parked for Window 2
- `{{$iteration}}` as the data-row number in collection-runner data iterations.
- Activity view entries for collection-runner, load, and stream (WS/SSE/gRPC) sends.
- Sidebar view sizing. VS Code gives no "size to content" for tree views; a possible alternative is a collapsed-by-default Environments view.
- Socket.IO and gRPC auto-generated header lists (carried over from GUI2).
