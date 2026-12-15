# GUI pass 2 fixes: DONE, GUI not hand-tested

Date: 2026-12-16. Trigger: Shuraim's second GUI pass (2026-12-15/16) with real Postman, OpenAPI and WebSocket use. All 9 items are implemented, with one commit per item and no push or publish. Nothing was checked in a real VS Code window (there is no display here). The webview changes are covered by a new happy-dom harness that loads the real `media/*.js`, and the manual checks are listed at the end.

## Commits

| Item | Commit | Summary |
| --- | --- | --- |
| 2 Stale state | `36a6246` | Unresolved-variable line refreshes on `.env` / `environments.json` changes and after a send. The WebSocket "Not connected" label follows the state. |
| 8 Bearer | `da27f58` | Token already starting with `Bearer ` is sent as-is (TS and Go, shared golden). OpenAPI apiKey `Authorization` imports as Auth Bearer. |
| 7 Swagger 2.0 | `72c07ec` | swagger2openapi conversion in memory. swaggo fixture. |
| 1 Variables UI | `97db069` | Environments view, add-variable flow, path params (TS and Go), base URL prompt for relative servers |
| 3 Protocol selector | `d9aa798` | Top-left request type selector. New Request asks for the type. |
| 4 Multipart | `5fb5e44` | Postman-style form-data table. Stale pre-send error cleared on body type switch. |
| 5 WS binary | `857c77a` | UTF-8/JSON binary frames decoded, with a Message / Hexdump toggle. Hexdump with ASCII column. |
| 6 WS handshake | `3e4d1eb` | Handshake info shows the sent request (masked). Auto headers for WebSocket and SSE. |
| 9 Load UI | `7aafc82` | Load Test panel, shared caps (parity with Go), canvas chart, cards, Stop |
| Packaging | `f88b52e` | `media/load.js` / `load.css` were missing from the VSIX allow-list. Fixed and guarded by a test. |
| Docs | (this commit) | This file, TODO |

## Per item

### 1. Variables UI
- **Environments view** (`plainwire.environments`, in the Plainwire sidebar under Requests, `src/ui/envView.ts`):
  - Lists environments, with the active one marked "active" and a check icon. The inline check sets an environment active.
  - Shows the variables under each environment by source: `.env.<env>`, then `environments.json`, then a "Shared (.env)" node. Overridden names are marked.
  - Title buttons: Create Environment, Add Variable, Edit environments.json.
  - Context menus: Add Variable, Set Active and Delete Environment on an environment; Edit (click), Move (Secret / Plain) and Delete on a variable.
  - Secret values (anything from a `.env` file, or a secret-looking name) are never shown.
- **Add Variable** asks, in order: the environment (if none is active, with a create option), the name, the storage (Plain value goes to `environments.json`; Secret for this environment goes to `.env.<env>`; Shared secret goes to `.env`), then the value (a password box for secrets).
  - Secret-looking names list the secret choices first.
  - Writing a `.env` file offers to add `.env` / `.env.*` to `.gitignore` when they are not covered.
  - `.env` edits keep the other lines and comments, and fill an import hint line `# NAME=` in place (`src/model/envEdit.ts`, pure, tested).
- **Unresolved {{var}} offers the flow**: each unresolved name under the URL is a link button, Ctrl/Cmd+click on it inside the URL does the same, and the Send prompt has an **Add Variable...** button that walks through each missing name.
- **Path params (model chosen: per request, fallback to environment):**
  - `{{names}}` in the URL path (after `scheme://host` or a leading `{{baseUrl}}`) appear in the Params tab under **Path params**.
  - A value there is saved in the request file as `"pathParams": [{name, value}]` and used **only in that URL**. An empty value falls back to the environment or `.env` (use that for secrets).
  - The Go CLI parses and resolves `pathParams` the same way, with shared golden cases in `test/fixtures/parity/pathparams.json`.
  - Documented in `docs/VARIABLES.md`. I chose per request because ids differ between endpoints, and environment-only values would collide.
- **Relative server on import** (`/api/v1`): the import asks for the origin (default `http://localhost:8080`) and stores `origin + /api/v1` as `baseUrl`. The "edit environments.json" warning is replaced by a note. Esc keeps the relative value.

### 2. Stale state bugs
- (a) Root cause: only the requests folder was watched, and `.env*` live at the workspace root. The fix:
  - watches `.env` / `.env.*` at the root;
  - also reacts to create and delete of `environments.json`, and to `onDidSaveTextDocument` for those files;
  - re-posts the variable info after every HTTP response.
  - The webview line clears when the new info says everything resolves (regression test). `isVariableSource` is pure and tested.
- (b) Root cause: when the cursor was in the message editor, the "keep focus" re-render updated the buttons but not the "Not connected" label, and left a stale "Not connected" error box. The label now has an id and is updated, the Emit button is included, and a "Not connected..." error is cleared when the state becomes open. The regression test fails on the old `editor.js`, and I verified that.

### 3. Protocol selector
- A `select.proto` is the first control in the URL bar: HTTP, GraphQL, WebSocket, SSE, Socket.IO, gRPC. The method dropdown now lists only HTTP methods and is shown for HTTP and GraphQL.
- GraphQL is HTTP with a GraphQL body (switching sets POST and opens the Body tab). GraphQL to HTTP keeps the query and variables as a JSON body.
- `setKind` got a `quiet` flag instead of a render hack.
- **New Request** first shows a type quick pick (6 types), then the name. The prefix shortcut still works and wins over the pick (`POST x`, `WS x`, `SSE x`, and new: `SIO`, `Socket.IO`, `GRPC`, `GraphQL`, `GQL`). `parseNewRequestName` is pure and tested.

### 4. Multipart tab
- Table columns: enabled, Key, Type (Text/File), Value, Content-Type, Description, delete. It uses a fixed layout with a `colgroup`, a minimum width of 760 px and horizontal scroll instead of truncation.
- The file path field takes the full width of the Value column, its tooltip is the full path, and **Choose...** is a labeled button.
- The Content-Type column is labeled, and its placeholder "auto" has a tooltip and help text: "Empty = auto: detected from the file extension". Text parts show "text (none sent)", which is what happens on the wire.
- New optional `description` per form-data field. It is saved in the request file and never sent. The Go CLI ignores unknown keys, so there is no change there.
- The "stale validation banner" was the response pane still showing a pre-send refusal ("File upload: no file chosen. Nothing was sent.") after the body type changed. Changing the body type now clears a "Nothing was sent" response and the error box (regression test).

### 5. WebSocket binary frames
- `shownFrame` (pure): binary frames that are valid UTF-8 with no control bytes are decoded, and the text is shown up to 256 KB (it was 64 bytes of hex). JSON is pretty-printed by the existing timeline renderer.
- Each binary frame gets a hexdump (offset, 16 bytes split 8+8, `|ASCII|`), capped at 16 KB with "... N more bytes not shown".
- The webview has a per-frame **Message / Hexdump** toggle for UTF-8 frames. True binary frames show only the hexdump, with a "binary" tag. Copy copies the current view.
- If redaction changed the decoded text, the hexdump is dropped, because its ASCII column would show the secret. The same applies to true binary frames whose bytes contain a registered secret.

### 6. WebSocket handshake and auto headers
- The handshake info now starts with "Handshake request", `GET /path HTTP/1.1` and the headers the `ws` client wrote. Credentials are masked by name, keeping the scheme word (`Bearer ••••••`, cookie names kept). `Sec-WebSocket-Key` is shown, since it is a nonce. Then comes "Handshake 101 ..." with the response headers. A refused upgrade also shows the request.
- **Auto-generated headers** now cover WebSocket (Host, Connection, Upgrade, Sec-WebSocket-Version, Sec-WebSocket-Key, Sec-WebSocket-Protocol, Authorization) and SSE (Host, User-Agent, Accept `text/event-stream`, Cache-Control, Accept-Encoding, Accept-Language, Sec-Fetch-Mode, Connection, Authorization). Both lists are **checked on the wire** against a local server: the set of names received equals the list plus your own headers.
- SSE now sends `User-Agent: Plainwire/0.1.0`. Before, Node's fetch sent `node`.
- **Socket.IO and gRPC are not covered.** Their Headers tab shows a note that the transport adds its own headers. Added to TODO.

### 7. Swagger 2.0 import
- `convertSwagger2` uses `swagger2openapi.convertObj` with `patch: true, warnOnly: true, resolve: false` (no file or URL is read). It is loaded with a dynamic import.
- The import report starts with "Converted from Swagger 2.0 to OpenAPI 3.0.x with swagger2openapi before import." and also lists patches and conversion warnings.
- Scheme-relative servers (no `schemes`, which gives `//host/base`) get `http:` for local hosts and `https:` otherwise, with a note.
- The mock server's `loadOpenApiSpec` accepts Swagger 2.0 too.
- The swaggo-style fixture is `test/fixtures/openapi/swaggo-2.0.yaml` plus `.json`. It has `securityDefinitions` BearerAuth as an apiKey header Authorization, `basePath /api/v1`, `host localhost:8080`, path param `{id}`, a body param with `$ref` definitions, and tags. The test checks:
  - the URL `{{baseUrl}}/users/{{id}}`;
  - Auth Bearer `{{BEARER_AUTH}}` and no raw Authorization header;
  - the JSON body sample `{"name":"Ada"}`;
  - `baseUrl` `http://localhost:8080/api/v1`;
  - the `.env` hint.
- A variant without `host` exercises the relative-server prompt helpers.

### 8. Bearer normalization
- `bearerHeaderValue(prefix, token)` in TS and `build.BearerHeaderValue` in Go: if the resolved token, after leading whitespace, starts with the prefix (case-insensitive) followed by whitespace and a non-space character, it is sent as-is; otherwise `prefix + " " + token`.
- 10 shared golden cases in `test/fixtures/parity/bearer.json` cover both directions: plain, already prefixed, lower case, tab, leading spaces, "Bearerabc", "Bearer " alone, custom prefix, and an empty prefix. Snippets use the same rule.
- Import: `http bearer` already became Auth Bearer. **apiKey in header `Authorization`** (the swaggo pattern) now also becomes Auth Bearer `{{VAR}}` instead of a raw header. Normalization makes both "Bearer x" and "x" values work.

### 9. Load test UI
- Command **Plainwire: Load Test...**, also on the folder and request context menus. It opens a panel with Virtual users, Duration (s) and Rate cap (req/s). Validation messages appear and Start is disabled.
- Host gate:
  - loopback runs directly;
  - other origins need a modal confirmation listing the origins, VUs, duration and rate ("I own or may load-test these hosts"), asked on every run and never stored;
  - the run is pinned to the confirmed origins;
  - an unresolved host refuses the run before anything is sent.
- Chart: a canvas, no library, one point per second. It plots VUs and req/s on the left axis, p50 and p95 in ms on the right axis, and the error rate dashed (0 to 100%). Theme colors come from `--vscode-charts-*`.
- Cards: total, errors %, p50, p95, p99, avg req/s. Below them are status counts and the top 5 errors (masked).
- **Stop** works and closing the panel also stops the run. "Stopped early" is reported.
- **Engine sharing:** the caps, validation and its messages, the loopback rule and the percentiles are in `src/load/caps.ts`. They are checked against the Go constants and functions by the same golden file `test/fixtures/parity/load.json` (`cli/internal/load/parity_test.go` is new). So the caps cannot drift without a failing test.
- The run loop is a TypeScript port (`src/load/engine.ts`) on top of the collection runner. Running the Go engine would mean shipping the CLI binaries. Differences are documented honestly in `docs/LOAD.md`:
  - Node fetch vs Go net/http;
  - its own burst-1 scheduler vs `x/time/rate`;
  - redirects not followed;
  - a modal per run vs `--allow-host`;
  - no report file.

## Libraries added

| Package | Version | License | Where | Size |
| --- | --- | --- | --- | --- |
| swagger2openapi | 7.0.8 | BSD-3-Clause | bundled in `dist/extension.js` | +247,911 bytes minified with its bundled deps: swagger2openapi 116,400, oas-resolver 94,088 (includes its `yaml`), node-fetch-h2 16,756, http2-client 10,441, reftools 4,136, fast-safe-stringify 2,380, oas-schema-walker 1,655, oas-kit-common 1,647, call-me-maybe 408. All are MIT or BSD-3-Clause. The node-fetch code is bundled but never called (`resolve: false`). |
| happy-dom | 21.0.4 | MIT | dev only (webview tests) | not shipped |

## Verification

| Check | Before (`ad63737`) | After |
| --- | --- | --- |
| Vitest | 43 files, 698 passed | **55 files, 813 passed** (+115) |
| Go tests (`go test -v ./...`, PASS lines incl. subtests) | 131 | **134**, plus 3 new parity tests that load shared golden files (bearer, path params, load caps) |
| `go vet ./...` | clean | clean |
| tsc --noEmit | clean | clean |
| eslint src test | clean | clean |
| Smoke (activation) | 29/29 commands | **38/38** commands, SMOKE OK |
| Production build | ok | ok (`vscode:prepublish`) |
| `dist/extension.js` (production) | 1,497,310 | **1,775,197** (+277,887; swagger2openapi is about 248 KB of it) |
| VSIX | 37 files, 1,552,358 bytes | **39 files, 1,650,336 bytes** (1.57 MB, +97,978) |
| Isolated install | ok | `code --user-data-dir <tmp> --extensions-dir <tmp> --install-extension plainwire-0.1.0.vsix` OK. `--list-extensions` shows `shuraim.plainwire@0.1.0`. The installed package has the views `plainwire.requests` and `plainwire.environments`, 38 commands, and `media/load.js` / `load.css`. |

The new webview harness (`test/helpers/webview.ts`) runs the real `media/editor.js` and `media/load.js` in happy-dom with a stubbed `acquireVsCodeApi`. It has no Monaco bundle, so it uses the textarea fallback, and it has no canvas rendering.

## Honest gaps

- **No real VS Code GUI test.** The tree view, quick picks, modals, file watchers, the canvas drawing and the layout were not seen on screen.
- Clicking a `{{var}}` inside the **Monaco** body editor does not open Add Variable. Only the URL (Ctrl/Cmd+click), the links under the URL and the Send prompt do.
- `.env` refresh relies on VS Code's file watcher. A file excluded by `files.watcherExclude` and edited outside VS Code is only picked up on the next environment switch or send.
- The Environments view reads `.env.<slugified env>`. A legacy `.env.<raw name>` (which the resolver still reads) is not shown there. Deleting an environment leaves its `.env.<env>` file alone (by design, it says so).
- The `.gitignore` check is a heuristic (simple globs and negations, root-level only).
- Path param values are inserted as typed, not URL-encoded (same as other variables). Copy as cURL and Code snippets keep `{{id}}`, not the request's path param value.
- The WebSocket handshake request comes from the `ws` client's internal `_req` (`ws` 8.x). If a future `ws` drops it, the info says "Handshake request: not available".
- Socket.IO and gRPC have no auto-generated headers list. Socket.IO binary arguments are still `[binary N bytes]` without decode or hexdump (TODO).
- The load panel's engine is a port, not the Go engine (see item 9). The rate cap timing was checked in a test (20 req/s for 2 s gives 30 to 44 requests) but not under heavy load. Results are not exported to a file.
- The `env.pick` quick pick ("Switch Environment" > Create) still has its own create flow, separate from the view's `createEnvironment` (same behaviour, duplicated code).

## Manual checks for Shuraim

1. Environments view: create an environment and see it marked active. Add a plain variable and a secret: check the files (`environments.json`, `.env.<env>`), the `.gitignore` offer, the masked secret in the tree, Move (Secret / Plain), Delete, and switching active via the check icon.
2. Open a request with `{{TOKEN}}` unresolved: click the link under the URL, Ctrl/Cmd+click the variable in the URL, and Send then **Add Variable...**. After saving `.env`, the red line should disappear without reopening the editor, and also after a 200 send.
3. Import the swaggo `swagger.yaml` (and one without `host`): conversion note in the report, base URL prompt, Auth tab is Bearer `{{BEARER_AUTH}}`, Params tab shows Path params `id`. Type 42 there and send.
4. Protocol selector: switch through all 6 types and back. GraphQL to HTTP should keep the query. New Request: type pick, plus the `WS Chat` prefix.
5. Multipart: long file path fully readable (tooltip), Content-Type column readable at narrow widths (horizontal scroll), Description saved. Send with an empty file field, then switch to File: no stale error.
6. WebSocket against a server sending binary JSON: pretty JSON shown, Hexdump toggle, Copy. Connect while the cursor is in the message editor: the label should say Connected. Handshake info should show the request headers with `Bearer ••••••`.
7. Headers tab on WebSocket and SSE requests: auto section present. Socket.IO and gRPC: note shown.
8. Load Test on a localhost folder (no prompt) and on a remote host (modal). Watch the chart and cards update, then Stop, then Run again. Close the panel mid-run: it should stop.
9. Light, dark and high-contrast themes: the protocol selector, form-data table, hexdump, chart colors and legend.
