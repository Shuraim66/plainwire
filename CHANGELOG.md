# Changelog

## Pre-release cleanup (unreleased)
- Requests folder: `plainwire.requestsFolder` is the only setting (default `plainwire/`). The pre-release `plainwire.folder` setting, the one-time `api/` move offer and the CLI's `api/` fallback are gone; `plainwire run` and `plainwire mcp` default to `plainwire/`. Set `plainwire.requestsFolder` (or pass a path / `--requests-folder`) to use another folder.

## Rename environment (unreleased)
- Environments view: **Rename Environment...** (inline pencil, right-click, or F2 on a selected environment). Empty, reserved and duplicate names are refused as you type. The key in `environments.json` is renamed in place (order and variables kept); the active environment, captured values and open request tabs follow the new name. If `.env.<old>` exists you are offered to rename it to `.env.<new>`; when `.env.<new>` already exists it is left alone and you are told. A broken `environments.json` is not overwritten.

## Stale send-error banner, gRPC stream button spacing (unreleased)
- Fixed: a "Not sent: the message is not valid JSON" banner (gRPC, and the same refusals for WebSocket, Socket.IO, GraphQL subscription variables and HTTP body format) stayed after the message was fixed and sent. The banner now clears when the message is edited into valid JSON/XML, on every Send/Invoke retry, and when a message goes out. Unrelated banners (host not confirmed, connection errors) are left alone.
- Fixed: the gRPC Send / End stream / Cancel buttons touched each other; they now have a 4px gap like the other action bars.

## gRPC client and bidi streaming in the GUI (unreleased)

The gRPC method dropdown no longer disables client-streaming and bidirectional methods (the stale "not supported yet" hover is gone). Pick e.g. `Chat (bidi-streaming)`, Invoke sends the first message, Send sends more, End stream half-closes. COMPARISON.md and TODO.md no longer list it as missing.

## Drag to move in the Requests tree (unreleased)
- Drag requests and folders onto a folder (or the top level) to move their files. Folders cannot go into themselves or their subfolders; a name clash asks before replacing (the replaced item goes to the trash when possible) or skips it. Open request tabs follow the move and pick up the new folder's inherited headers and auth. Multi-select is on in the Requests view.
## MCP fresh-token masking (unreleased)
- MCP results (run_request, run_collection, open_stream, stream_read, stream_close, ...) now also mask tokens Plainwire did not know about: JWTs anywhere and the values of token-named JSON or form fields (`access_token`, `refresh_token`, `id_token`, `token`, `apiKey`, `client_secret`, `password`, ...). Descriptive fields (`token_type`, `expires_in`, `sessionId`) are kept. The request panel is unchanged and still shows responses as received.
## Postman export URLs (unreleased)
- Fixed: requests in an exported Postman collection showed no URL after importing it into Postman. The URL had only `raw`; it now also has `protocol`, `host`, `port`, `path`, `query`, `hash` and `variable`, the way Postman writes them (`{{baseUrl}}/branches` gives host `["{{baseUrl}}"]`, path `["branches"]`; `{{id}}` path params become `:id` with a variable). Query typed into the URL is listed in `query` too.
- Postman import keeps a `#fragment` when the query is moved to the params table.
- OpenAPI export: query typed into the URL (`{{baseUrl}}/items?page=1`) becomes a query parameter. The .http export was audited and already wrote URLs correctly.
## MCP stream_read cursor clamp (unreleased)
- Fixed: `stream_read` with an `after` past the last event moved the session cursor beyond it, so the next events were skipped as already read, `unread` was wrong and `stream_close` returned no unread events. An out-of-range `after` is now clamped to the last event, reported as `cursorClamped`, and never moves the cursor. `stream_close` reports `unread` (and `unreadTruncated` if more than fit).
## Theme-aware form controls (unreleased)
- Fixed: the WebSocket load **Message template** box (and any other unstyled text field, dropdown or textarea in Plainwire panels, such as plain-textarea script fallbacks and pre-run fields) showed as a white box in dark themes. All webview controls now use VS Code input/dropdown theme colors, native widgets follow the theme's light/dark color scheme, and disabled fields dim instead of turning white.
## WebSocket load test (unreleased)
- **Load Test** on a WebSocket request (editor button and tree context menu): virtual users are connections, with the fixed, ramp, spike and peak profiles, a send interval, a message template (`{{vars}}`, `{{$uuid}}`, `{{$vu}}`, `{{$iteration}}`), and optional echo matching for latency.
- Cards: connections, messages sent and received, msg/s, errors, disconnects and echo (or connect) p95. The live chart shows connections, sent and received msg/s, latency and error rate. Details list close codes and top errors. History, reopen and Compare work for WebSocket runs.
- The host gate and caps are the same as HTTP load: loopback runs directly, other hosts are confirmed, more than 100 connections always asks, at most 1000 connections, 1000 msg/s in total, 100 new connections a second and 10 minutes. Stop closes every connection with code 1000.
- Socket.IO, SSE and gRPC load tests are not supported. Folder load tests still skip streaming requests.
## MCP stream_send accepts JSON (unreleased)
- `stream_send` `message` may be a string or a JSON object/array (e.g. `{"action":"subscribe"}`); `json: {...}` works as an alias. Objects are serialized to JSON text for WebSocket, sent as a JSON payload for Socket.IO and used as the gRPC request message (arrays are refused for gRPC). Previously a WebSocket object message failed with "message (a string) is required".
- Secret `{{variables}}` are refused in object values too (checked on the serialized form).
## Stream timeline shows what was received (unreleased)
- WebSocket, SSE, Socket.IO, gRPC and GraphQL subscription timelines in your own request panel show incoming messages, SSE event names and ids, response headers, gRPC response metadata and trailers, and server close reasons as received, the same rule as the HTTP response panel.
- Messages you send (WebSocket Send, Socket.IO Emit, gRPC Invoke and Send) are shown as typed. Only the values of secret-named `{{variables}}` they use are masked, so a value you typed yourself is no longer hidden.
- Still masked: errors, the handshake request headers (your auth), connect URLs, the Activity log, and every MCP stream result.
## Scripts: pw.response.status is the number (unreleased)
- `pw.response.status` is now the numeric status (`200`); the reason phrase moved to `pw.response.statusText` (`"OK"`); `pw.response.code` stays as an alias of `status`. **Breaking** for scripts that compared `pw.response.status` to a phrase: use `statusText`.
- Postman import converts `pm.response.status` to `pw.response.statusText`; Postman export maps `pw.response.status` to `pm.response.code` and `statusText` to `pm.response.status`.
- Clearer failures: `to.have.status` says `expected response status 500 to be 201` (not the whole response object), `to.have.header` names the header, and `equal`/`eql` note when a number is compared with the same string.
## Load test history reopens a run (unreleased)
- Clicking a History row in the load test panel reopens the full result: summary cards, chart, per-request table, status counts and top failure reasons, with a Back to current run button. The newest 20 runs keep this detail in workspace storage (chart thinned to 300 points, 100 per-request rows, 50 status codes); older and previously saved runs open summary-only with a note.
## Load test: HTTP errors and failed checks counted apart (unreleased)
- A load-test request that fails is now either an HTTP error (network error, not sent, unexpected status) or a failed check (expected status, but an assertion, capture or script test failed). Summary cards, the per-request table, the chart (separate dotted line), the hover tooltip, top failure reasons, History and Compare show both. 200 responses with a failing script test no longer show a 100% error rate.
- CLI `plainwire load`: `failedChecks` / `failedCheckRate` in the JSON report (report and per request), a "failed checks" line and a "check %" column in the table. `errors` / `errorRate` now count HTTP errors only. Exit code is unchanged: 1 on either.

## Request tabs survive reload (unreleased)
- Request tabs open before a window reload (Developer: Reload Window, extension update, restart with restored editors) come back attached to their files, with the same Params/Headers/Body and response tab. A tab whose file was deleted or is outside the requests folder is closed. The last response is not restored (it is never written to disk).

## Unmasked response panel (unreleased)
- The response panel no longer masks secrets: Pretty, Raw, Headers, Copy, Save, Find and the in-panel history show the body, headers (including `Set-Cookie`) and final URL exactly as received. Masking stays where values leave the panel: MCP results, HTML/JUnit reports, runner and CLI output, logs, the Activity view, errors and snippets.

## MCP streaming (unreleased)
- Extension MCP server: new tools `open_stream`, `stream_send`, `stream_read`, `stream_close` and `list_streams` let agents open saved WebSocket, SSE, Socket.IO and gRPC requests (unary, server-, client- and bidi-streaming), send messages, read events by cursor with an optional wait, and close. Sessions have IDs, a cap on events kept (drops are counted), per-event text cap, idle expiry (5 min), a lifetime limit (30 min) and a maximum of 8 sessions. They close when the agent disconnects.
- Same host gate as the other tools: loopback plus `.plainwire/mcp.json` `allowedHosts`, checked on the connect URL, every SSE redirect and the OAuth2 token request. Every event, error and result is masked. Messages written by the agent cannot use secret variables.
- Go CLI `plainwire mcp`: streaming requests answer with a pointer to the extension's stream tools (the CLI has no stream clients).
- `run_request` on a streaming request now names `open_stream`.

## Response folding (unreleased)
- Response Body: Pretty JSON (and XML/HTML) shows in a read-only code view with fold arrows on every block, plus Fold all, Unfold all, Find (Ctrl+F) and Wrap buttons. Folds and scroll position stay when switching Pretty/Raw or tabs for the same response; a new response starts unfolded. Bodies over 2 MB use the plain view.
- Response: Save... writes the body to a file (save dialog, extension from the Content-Type); Copy copies the body as shown; the Headers tab has Copy headers.

## GUI pass 4 fixes (unreleased)
- Load test panel: fields in an aligned grid (label, control, help), Start in its own row with the run length; the tab title shows the request name instead of "Load: undefined" when opened from the editor.
- Load chart: VUs on their own axis, req/s on its own scale, hover tooltip with each second's values. Finished runs are saved (workspace storage, newest 50) and can be compared side by side.
- WebSocket: the "Not connected." banner no longer sticks while connected.
- Headers: names and values are trimmed on send and save. Invalid headers give a clear message with a hint (Auth tab > Bearer) instead of a raw Headers.append error, and nothing is sent. A raw `Authorization` header holding a bare token gets `Bearer ` in front (no double prefix). Same in the Go CLI.
- GraphQL: the schema is fetched automatically when a URL is pasted or left, if the host is already trusted (otherwise the toolbar says to press Fetch schema). The explorer is open by default; GraphQL mode shows only the GraphQL body.
- Scripts tab: full-width code editors with JavaScript highlighting. Script-only requests now get the Tests tab, and a labelled Script logs tab.
- Visible entry points: Set up MCP button on the Requests view toolbar; a Proxy box in each request's Settings tab (plus Plainwire: Proxy Settings...); the Requests view ... menu now lists load test, mock server, export, run report, captured variables, cookies, OAuth2 tokens, trusted hosts, proxy and license status.
- README and Marketplace description list every feature area.

## Window 4 (unreleased)
- Editor: request docs moved from a Notes box under Settings to their own Docs tab (HTTP, WebSocket/SSE/Socket.IO, gRPC). Markdown preview (headings, lists, task lists, code, quotes, links), Edit/Preview toggle, a dot on the tab when docs exist, and Insert template (built from parameter, header and auth names only, never values). Raw HTML shows as text; only http(s) links open, through VS Code. The request tab row no longer wraps; it scrolls.
- Proxy support (docs/PROXY.md): HTTP, HTTPS and SOCKS5/SOCKS5h proxies from `plainwire.proxy` (user settings), VS Code's `http.proxy`, or `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY`. Bypass list, loopback always direct, credentials in SecretStorage (Plainwire: Set Proxy Credentials) and masked everywhere. Works for editor sends, SSE, NTLM, the runner and the MCP server (`--proxy`, `--proxy-bypass`, `--no-proxy-env`). A bad proxy fails closed. No new dependency. Not yet for WebSocket, Socket.IO or gRPC.
- Go CLI: honouring `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` is now covered by a test.
- .http export: request docs are written as `#` comment lines under the `###` title.

## Window 3 (unreleased)
- Pre/post-request scripts (`pw.*`, a subset of Postman's `pm.*`) are now available in a sandbox with a 1 s timeout and no file, network or process access. A pre-request error stops the send. Post-script tests become checks. Script logs are redacted. See docs/SCRIPTING.md. The Go CLI does not run scripts and warns when a request has them.
- Postman import: pre-request and test scripts are converted from `pm.*` to `pw.*`. Unsupported APIs are reported for each request, and no code is dropped.
- Editor: new Scripts tab.
- Pre-run requests (new Pre-run tab and `preRun` in the request format): run other saved requests before a request, under one of these conditions: always, only once, every X minutes, when a variable has a value, or when a variable is empty. You can also clear cookies first. Captures chain into the main request. Pre-run requests go through the host gate. If a step cannot be sent, the main request is not sent. Works in the editor, the runner and the extension's MCP server, but not in the Go CLI. See docs/PRERUN.md.
- Script `console.log` output is now shown in a Logs tab in the response panel, in a collapsible block on each runner row, in the HTML report, and in MCP `run_request` results. All of it is redacted.
- Extension MCP server: in-memory cookie jar for the server process. Cookie values are masked.
- Go CLI: `plainwire mcp`, an MCP server on stdio with list_requests, get_environments, run_request and run_collection. Same loopback/allowlist host gate on every hop and the same secret masking as the extension's server. No import tool in the CLI.
## 0.1.0 - first public release (DRAFT, date set at publish)

Release notes draft. Everything under "Unreleased" and "0.1.0 - unreleased" below ships in this release; this section is the short version for the Marketplace.

- Requests as plain JSON files in your repo (one file per request, folders are collections). No account, no sign-in, no telemetry, works offline. The free core stays free.
- Request editor with params, headers, bodies (JSON, text, XML, form, multipart with files, binary file, GraphQL), highlighted responses, in-memory history.
- Auth: basic, bearer, OAuth2 (client credentials, authorization code + PKCE), AWS SigV4, Digest, client certificates (mTLS).
- Protocols: HTTP, GraphQL with schema explorer and autocomplete, WebSocket, SSE, Socket.IO, gRPC (unary and server streaming).
- Environments with `{{variables}}`, secrets in `.env` files; assertions and response captures for chaining.
- Collection runner with data files, iterations, parallel runs and standalone HTML reports. Go CLI `plainwire run` / `plainwire load` for CI.
- Importers: Thunder Client, Postman, OpenAPI 3 (with re-sync), cURL, all with a preview and secrets moved to `.env`. Code snippets: cURL, fetch, Python requests, Go.
- Local mock server (127.0.0.1 only) from request files or OpenAPI.
- Security: first send to a new host asks first, cross-origin redirects drop secret headers, writes confined to the requests folder, secrets masked in outputs and reports.
- Final audit fixes: the mock server refuses non-loopback `Host` headers (DNS rebinding) and no longer throws on invalid configured headers; gRPC proto imports are only resolved inside the workspace; the CLI is built with Go 1.27.5 (stdlib security fixes).

## Unreleased

### Window 2 (2026-12-16)
- GraphQL visual query builder (Explorer > Builder): schema tree with checkboxes and inline arguments, synced both ways with the query text. Fragments, variable definitions, directives and other operations are kept; rebuilding reformats the query and drops comments.
- GraphQL schema from a local file ("Schema file..."): SDL (`.graphql`, `.graphqls`, `.gql`) or introspection JSON.
- GraphQL subscriptions over WebSocket (graphql-transport-ws): Subscribe / Stop subscription, events in the stream timeline. The legacy subscriptions-transport-ws protocol is not supported.
- MCP server (free): "Plainwire: Set up MCP" writes `.mcp.json` (Claude Code), `.cursor/mcp.json` (Cursor) or `.vscode/mcp.json` (VS Code). Tools: `list_requests`, `run_request`, `run_collection`, `get_environments`, `import`. Loopback only unless you list origins in `.plainwire/mcp.json` `allowedHosts`; secrets are masked in every tool result.
- `{{$iteration}}` is the data-row number in collection-runner data runs.
- Activity also records collection-runner results, load runs (one entry per run) and stream connections (`source:runner|load|stream|editor` filter).
- Headers tab lists the auto-generated gRPC metadata and Socket.IO handshake headers.
- Environments and Activity views start collapsed.

### Window 1 (2026-12-16)
- Paste / Copy / Cut in every Monaco editor (body, GraphQL query and variables, gRPC and WebSocket messages) go through the extension host clipboard: Ctrl/Cmd+V, Ctrl/Cmd+Shift+V, Ctrl/Cmd+C/X and the right-click menu. One paste per key press (native paste event deduplicated), one undo step.
- Request editor layout: Row 1 Protocol | Method | URL | Send; Row 2 environment, Save, Copy as cURL, Snippets, Load Test, an overflow menu (Cookies, Open request file) and the file path; tabs below. Secondary actions collapse into the overflow menu at narrow widths. Response always on the right.
- Load panel: no "null" text before a run (same bug fixed in the WebSocket/SSE Settings tab).
- Copy as cURL is not offered for WebSocket, Socket.IO and gRPC (tree menu and editor); GraphQL and SSE (`-N`) covered by tests.
- gRPC: service/method dropdown next to the URL, methods load automatically on open and when the target changes (no prompt for untrusted hosts until you press Refresh), Refresh works in any state, proto files and import paths under "Service definition".
- Load testing: Fixed / Ramp up / Spike / Peak profiles, iterations mode, think time, up to 1,000 VUs (warning and confirmation above 100), p95 threshold PASS/FAIL (CLI exit 1), per-request table, latency metric dropdown, live cards. CLI flags `--profile`, `--ramp-up`, `--ramp-down`, `--base-vus`, `--iterations`, `--think-time`, `--threshold-p95`.
- Dynamic variables `{{$uuid}}`, `{{$guid}}`, `{{$timestamp}}`, `{{$randomInt}}`, `{{$vu}}`, `{{$iteration}}`, fresh per request in the extension, runner, load tests and CLI.
- Activity view in the sidebar: every send, newest first, with a filter (text, `status:5xx`, `method:post`, `env:...`, `error`); click to re-open the request.
- Re-import warning when an import would only add "-2" copies.

### GUI pass 2 fixes (2026-12-16)
- Fix: the "Unresolved variable" line under the URL stayed after the variable was defined in `.env` and the request sent fine. Editors now re-check variables when `.env`, `.env.<name>` or `environments.json` is created, changed, deleted or saved, and after every send.
- Fix: the WebSocket/Socket.IO message pane could keep saying "Not connected" while connected (when the cursor was in the message editor), and a "Not connected" error from an earlier Send stayed visible after connecting.
- Environments view in the Plainwire sidebar: environments with the active one marked, variables by source (`environments.json`, `.env.<env>`, shared `.env`), create environment, add/edit/delete variables, and a secret toggle that moves a variable between `environments.json` and a git-ignored `.env` file. Secret values are never shown. See docs/VARIABLES.md.
- Unresolved `{{vars}}` under the URL are links that open Add Variable (also Ctrl/Cmd+click in the URL, and an Add Variable button in the Send prompt).
- Path params: `{{names}}` in the URL path appear in the Params tab under "Path params". A value there is saved per request (`pathParams`) and used only in its URL; empty falls back to the environment. The CLI resolves them the same way.
- Imports with a relative server (for example `/api/v1`) ask for the server origin instead of telling you to edit environments.json.
- Protocol selector at the top-left of the request editor (HTTP, GraphQL, WebSocket, SSE, Socket.IO, gRPC), separate from the method dropdown, which now only lists HTTP methods. GraphQL to HTTP keeps the query as a JSON body. **New Request** asks for the type first; the name prefix shortcut (`POST ...`, `WS ...`, `SSE ...`, now also `SIO`, `GRPC`, `GraphQL`) still works and wins.
- Multipart tab: Postman-style form-data table with aligned Key / Type / Value / Content-Type / Description columns. File paths are no longer truncated (full path in the field and its tooltip), the per-part Content-Type column is labeled and explained (empty = auto from the file extension), and the new Description is saved in the request file but never sent.
- Fix: after a send was refused for a file field ("File upload: no file chosen"), switching the body type (for example Multipart to File) left that error showing for fields that were no longer visible.
- WebSocket binary frames: frames that contain UTF-8 text (often JSON) are shown decoded, JSON pretty-printed, with a **Message / Hexdump** toggle (like Postman's Show Message / Show Hexdump). Other binary frames show a hexdump with offsets and an ASCII column (first 16 KB). Decoded text is shown up to 256 KB, so normal messages are no longer cut at 64 bytes. If a frame contains a masked secret, its hexdump is hidden.
- WebSocket handshake info in the timeline now shows the request that was sent (request line and headers, credentials masked, the scheme word like `Bearer` kept), not only the server's response. A refused upgrade shows it too.
- Headers tab: the Auto-generated headers section now covers WebSocket (Host, Connection, Upgrade, Sec-WebSocket-Version, Sec-WebSocket-Key, Sec-WebSocket-Protocol, Authorization) and SSE (fetch defaults plus Accept, Cache-Control, User-Agent), checked on the wire. SSE requests now send `User-Agent: Plainwire/0.1.0` like HTTP ones. Socket.IO and gRPC say their transport adds headers that are not listed yet.
- Load Test panel in the extension (right-click a folder or request, **Load Test...**): VUs, duration and rate cap with the CLI's caps (100 VUs, 10 minutes, 1000 req/s, 1,000,000 requests); loopback hosts run directly, any other host needs a confirmation per run and the run is pinned to the confirmed hosts; a live canvas chart (VUs, req/s, p50/p95 latency, error rate); summary cards (total, errors %, p50, p95, p99, avg req/s), status counts, top errors; Stop. Caps, validation, the loopback rule and the percentiles are shared with the CLI through golden test cases; the run loop is a TypeScript port (differences in docs/LOAD.md, for example redirects are not followed).
- Bearer auth: a token that already starts with `Bearer ` (any case) is sent as-is instead of `Bearer Bearer ...`. Same rule in the CLI.
- OpenAPI/Swagger imports: an API key in the `Authorization` header (the usual swaggo setup) now imports as Auth type Bearer `{{VAR}}` instead of a raw `Authorization` header.
- Swagger 2.0 (JSON or YAML) imports like OpenAPI 3: it is converted in memory with swagger2openapi (BSD-3-Clause), and the import report says so. `host` + `basePath` become the environment's `baseUrl` (http for local hosts, https otherwise when `schemes` is missing). The mock server accepts Swagger 2.0 too.

### GUI pass fixes (2026-12-15)
- Body editor is now Monaco (the VS Code editor), bundled locally - no CDN, works offline. Line numbers, highlighting for JSON, XML and GraphQL, colors follow the VS Code light/dark theme (and update when it changes), `{{variables}}` highlighted, red squiggles for syntax errors with the message on hover, Format JSON/XML (button or Shift+Alt+F, one undo step), Ctrl+Enter sends from inside the editor. GraphQL keeps schema autocomplete and validation.
- Fix: the body editor never loaded in the webview (its bundle in `dist/` was not an allowed resource root), so bodies were edited in a plain textarea. Replaces CodeMirror 6.
- Fix: body validation now really parses. JSON validity comes from `JSON.parse` (with `{{variables}}` masked), XML from a well-formedness parser (fast-xml-parser) plus checks for a single root element, text outside the root and undefined entities. Errors show line, column and message under the editor and as a red squiggle. A body like `{ date":"1,708,612,970.194", ...}` showed "Valid JSON" (and "Valid XML" in XML mode); the status now never says Valid unless the parse succeeded, and says "not checked" if the editor failed to load. Format XML refuses malformed XML.
- Headers tab: read-only, collapsible "Auto-generated headers" section listing what is actually sent on top of your headers - Host (from the URL), User-Agent, Accept, Accept-Encoding, Accept-Language, Sec-Fetch-Mode, Connection, Content-Type (from the body type), Content-Length (calculated when sent, or 0), Authorization from the Auth tab (masked; AWS SigV4 extras), Cookie from the cookie jar (values masked). A header you add with the same name is shown as overriding the auto one (no duplicates); an explicit Host is noted as not sent. Values were checked against the wire.
- HTTP requests now send `User-Agent: Plainwire/0.1.0` unless you set one (Node's fetch sent `node`).

### Post-launch 12: licensing code (offline)

- Offline Ed25519 license keys (`PW1.<payload>.<sig>`): Enter / Remove License Key and License Status commands, key in SecretStorage only, `plainwire.pro` context key. Missing, invalid or expired means free; nothing is gated yet. No public key is shipped yet, so every key is free in this build.
- Issuer-side Paddle webhook signature check and license signing (not bundled). No account, no network calls, no production keys.

### Post-launch 11: OpenAPI sync

- **Plainwire: Sync with OpenAPI File...** (palette or collection context menu): per-field three-way merge against the new spec using a new additive `origin` field (operation key, operationId, base hashes) written by OpenAPI import.
- Untouched fields are updated; fields edited on both sides keep yours and are reported. New operations are added; removed ones are listed, never deleted. Paths renamed in the spec are followed by operationId. Preview in the output channel, then a modal Apply.

### Post-launch 10: mock server

- **Plainwire: Start Mock Server...** serves request files (new optional `mock` response per request: status, headers, body, delay; edited in the Settings tab) or an OpenAPI 3 file (examples, or schema samples; `Prefer: code=` for other statuses; base-path mount).
- 127.0.0.1 only, no file serving or proxying, 1 MB body cap, CORS only for loopback origins, logs without headers or bodies. Status bar item to stop.

### Post-launch 9: CLI load testing

- `plainwire load <path>`: virtual users loop over the requests for a fixed duration, with an optional total rate cap. Reports requests, req/s, errors and error rate, latency min/mean/p50/p95/p99/max, the status distribution and the top failure reasons (table or JSON).
- Safety: a warning before every test. Non-loopback origins must be pinned with `--allow-host` or confirmed by typing `yes` (refused without a terminal). The run is pinned to those origins. Hard caps: 100 VUs, 10 minutes, 1000 req/s, 1,000,000 requests.
- Libraries: golang.org/x/time/rate and golang.org/x/term (BSD-3-Clause).

### Post-launch 8: data-driven runs, parallel iterations, HTML reports

- Data files (CSV with a header row, or a JSON array of objects): one iteration per row, columns become `{{variables}}`. Repeat runs without data. Captures chain within an iteration only.
- Parallel iterations (up to 16). Results are always reported in iteration order. Parallel iterations get their own in-memory cookies.
- Standalone HTML reports: no scripts, escaped, secrets masked, p50/p95. CLI: `--data`, `--iterations`, `--parallel`, `--reporter html`. Extension: **Run Collection with Data / Iterations...** and **Export HTML Report**.
- The extension and the CLI parse data files identically (shared fixtures). Library: csv-parse (MIT) in the extension; Go `encoding/csv` and `html/template` in the CLI.

### Post-launch 7: GraphQL schema explorer and autocomplete

- **Fetch schema** runs an introspection query with the request's own headers, auth, cookies and client certificate, after the usual host confirmation. The schema is cached in memory per URL for the session and never written to disk.
- The GraphQL query editor gets syntax highlighting, schema autocomplete (fields, arguments, types, enum values) and inline validation that tolerates `{{variables}}`.
- A schema Explorer: root fields with arguments and types, type browsing, deprecations, search, and click-to-insert (a whole operation with variables in an empty query).
- Libraries: graphql 16 and cm6-graphql 1.0 (with graphql-language-service), @codemirror/autocomplete and @codemirror/lint, all MIT and bundled.

### Post-launch 6: AWS SigV4, Digest auth, client certificates

- New auth types `awsv4` (AWS Signature Version 4, optional session token) and `digest` (RFC 7616: SHA-256 and MD5, `qop=auth`, one retry after the 401 challenge).
- New `settings.clientCert` for mutual TLS: PEM cert + key or PFX, optional passphrase and an extra CA added to the system roots (verification stays on).
- Works in the editor, Run Collection and the CLI. Streaming requests refuse them clearly. Secrets and passphrases are masked everywhere; certificate files follow the upload rules (outside the workspace needs confirmation).
- Postman `awsv4` / `digest` auth now import. cURL export emits `--aws-sigv4`, `--digest`, `--cert`/`--key`/`--cacert`.
- Libraries: aws4 (MIT) in the extension; aws-sdk-go-v2 signer (Apache-2.0), icholy/digest (MIT), go-pkcs12 (BSD-3-Clause), youmark/pkcs8 (MIT) in the CLI.

### Post-launch 5: import preview

- Every import (Thunder Client, Postman, OpenAPI, cURL) opens an Import preview before anything is written. It shows the exact files, conflicts with their new names, the .env files and secret variable names, fill-in variables, warnings and skipped items, with Import and Cancel buttons. It replaces the old count-only confirmation dialog.
- The preview is a dry run of the real writer. Sources imported together share planned names, so the preview matches the sequential import. If the workspace changes between preview and import, the report says so.

### Post-launch 4: Socket.IO

- Socket.IO requests (`"protocol": "socketio"`), built on socket.io-client 4.8 (MIT). They use the WebSocket transport only and never reconnect automatically. The namespace comes from the URL path, and the `socketio.path` setting is supported.
- An Emit tab with an event name and a Text/JSON draft. Every server event is shown in the timeline with its name and arguments. Secrets are masked.
- Same host gate, unresolved-variable check, TLS default and warnings as WebSocket. The CLI and Run Collection report these requests as SKIPPED. Tree badge `SIO`.

### Post-launch 3: gRPC (phase 1)

- gRPC requests (`"protocol": "grpc"`, `grpc://` / `grpcs://`) with unary and server-streaming calls.
- Schemas come from workspace `.proto` files or from server reflection (v1, then v1alpha), with a Load methods list in the new gRPC tab. The message is JSON. Headers are sent as metadata, auth as `authorization` metadata, and the timeout is the deadline. TLS verification can be turned off, loudly warned.
- The live timeline shows messages, response metadata, status, details and trailers, with sensitive metadata masked. Unknown fields and enum values are flagged as warnings before the call.
- Host gate covers gRPC origins. The CLI and Run Collection report gRPC requests as SKIPPED. Tree badge `RPC`.
- Libraries: @grpc/grpc-js and @grpc/proto-loader (Apache-2.0), protobufjs (BSD-3-Clause), grpc-js-reflection-client (MIT). Loaded on first use.

### Post-launch 2: OAuth2 authorization code + PKCE

- New OAuth2 grant `authorization_code`. It uses browser sign-in with a loopback redirect (random port, or a fixed `redirectUri`), PKCE S256 on by default, 256-bit `state` checked in constant time, and public clients (no secret) supported.
- The access token stays in memory. A refresh token is kept in VS Code SecretStorage and used before asking you to sign in again. **Plainwire: Clear OAuth2 Tokens** clears both.
- The sign-in and token hosts go through host confirmation. The callback page is static, with a strict CSP. Code, verifier, tokens and secret are masked everywhere.
- The CLI parses these requests but fails them with a clear reason and never sends them.

### Post-launch 1: variable chaining

- Capture response values into variables (`capture` in the request file: `json` path, `header` or `status`, optional `secret`). Editable in the Tests tab, used by later requests as `{{var}}`, in the extension (Send and Run Collection) and the CLI. Golden parity fixture shared by both.
- Captured values live in memory only (per environment per session in VS Code, per run in the CLI) and override file variables. Secret captures are masked everywhere, including variable tooltips. New **Plainwire: Captured Variables** command.
- A capture that finds nothing fails the request with a named check.
- Run Collection re-checks host trust before each request, so a host that comes from a captured value is confirmed before anything is sent to it.

### Launch polish 5

- OpenAPI 3.0 / 3.1 import (JSON or YAML), via **Plainwire: Import OpenAPI (3.0 / 3.1)** or the Import picker. Operations are grouped by tag and servers become environments. Parameters get example values, and bodies get the spec example or a schema sample. Security schemes become auth placeholders, listed as commented lines in `.env`. Warnings cover skipped callbacks, links and webhooks and best-effort composed schemas. External `$ref`s are never fetched. One-time import, no sync.

### Launch polish 4

- WebSocket and SSE requests: additive `"protocol": "websocket" | "sse"` field in request format v1, with WS/SSE in the method picker. WebSocket: headers, auth, subprotocols, connect timeout, Verify TLS, Connect/Disconnect, Text/JSON messages, Ping, close code and reason. SSE: event/id/data/retry, no auto-reconnect. Shared live timeline with filter, copy and clear, rendered as text only and kept in memory (2000 entries).
- Host confirmation gate, unresolved-variable check and secret masking apply to WebSocket and SSE connections.
- CLI and Run Collection report WebSocket and SSE requests as SKIPPED (table, JSON, JUnit) and never connect.
- Importers: Postman/Thunder items with `ws://` / `wss://` URLs become WebSocket requests, GET `Accept: text/event-stream` items become SSE requests, each with an import warning.
- Tree badges for WS and SSE requests. Copy as cURL for SSE adds `-N`.

### Launch polish 3

- Multipart file upload: form-data file fields (file picker, workspace-relative path, optional part Content-Type and file name) and a File (binary) body type. Files are read only at send time and never stored, logged or shown; files outside the workspace need a modal confirmation (CLI: `--allow-files-outside-root`), symlink escapes are refused. CLI parity. Postman/Thunder file fields and binary bodies, and cURL `-F name=@file` / `--data-binary @file`, are imported with their paths.
- Code snippets: Copy as Code Snippet for cURL, JavaScript fetch, Python requests and Go net/http. Variables stay unresolved, OAuth2 is a marked placeholder, files are referenced by path.
- Per-request settings: Verify TLS certificate (on by default; off is loudly warned in the editor, response, runner and CLI), follow redirects, max redirects, timeout. CLI honours them, `--strict-tls` forces verification. Imported from Postman `protocolProfileBehavior` and cURL `-k` / `--max-time`.
- CLI network errors now start with a plain-language headline (DNS, refused, timeout, reset, unreachable, TLS) like the extension.
- README settings table lists `plainwire.requestsFolder`.

### Launch polish 2

- Body editor: the Body tab is now a code editor (CodeMirror 6, bundled, works offline) with syntax highlighting and line numbers for JSON and XML, `{{variable}}` highlighting, inline JSON validation with line and column (unquoted variables allowed), XML tag-balance check, Format JSON / Format XML, and the Content-Type that will be sent shown for each body type. GraphQL query and variables use the same editor. Untouched bodies are saved byte-identical (CRLF kept).
- Cookie jar: `Set-Cookie` is captured per environment and matching cookies are sent on later requests and runs (domain, path, Secure, expiry, `__Secure-`/`__Host-` rules). A manual `Cookie` header wins per name. Cookies are looked up per redirect hop, so they never follow a cross-domain redirect. Stored in VS Code SecretStorage, never in workspace files. New **Cookies** button and **Plainwire: Manage Cookies** (masked values, explicit reveal, edit, delete, clear all). `Set-Cookie` values are masked in the response view and history. Setting `plainwire.cookies.enabled`.
- CLI: `--cookies` keeps an in-memory cookie jar for the run (opt-in), same precedence and redirect rules.
- Repository URL and Go module path now use the real owner (`github.com/Shuraim66/plainwire`), so `go install` and Marketplace relative links resolve once the repo is public.

### Launch polish 1

- Requests folder defaults to `plainwire/`, configurable with `plainwire.requestsFolder` (user or workspace). The CLI `plainwire run` default is `plainwire/` too.
- Sidebar "..." menu now always lists labeled import actions (Thunder Client, Postman, cURL), not only in the empty state.
- Imported environments with mixed-case names (e.g. "Opensearch") resolve their secrets from `.env.<slug>` (`.env.opensearch`) in both the extension and the CLI; no manual rename.
- Send and Run are blocked when `{{variables}}` are unresolved, with a message naming them and a hint when a similar name exists (`{{baseURL}}` vs `{{baseUrl}}`). Send offers an explicit "Send anyway"; Run fails the item without sending, like the CLI.
- Network errors read in plain language first (DNS lookup failed, connection refused, timed out, reset, unreachable, TLS/certificate) with the technical detail after.
- Tests tab names the missing field ("Expected is required", "JSON path is required") and shows an empty-state hint.
- Copy as cURL button in the request editor.
- Creating an environment asks for a name and base URL, then offers to jump to its entry or open a commented `.env.<slug>` secrets file.
- README: removed the screenshot placeholder section (no screenshots yet).

### Prelaunch: OAuth2, assertions, real-world importer validation

- OAuth2 client credentials auth (format version 1, additive). Token fetched before the request, cached in memory only (per VS Code session / per CLI run), refreshed 30 s before expiry, one retry on 401. The token endpoint goes through the same host confirmation (extension) and `--allow-host` pinning (CLI) as the API host; redirects from the token endpoint are not followed. Client secrets and tokens are masked in responses, history, runner results, reports and errors, and never written to disk or logs.
- Declarative assertions: `expect.maxTimeMs` and `expect.assertions` (JSON path, header, body checks). No scripts. Same results in the extension runner and the CLI (shared golden tests in `test/fixtures/parity/`). New Tests tab in the request editor.
- Importers: Thunder tests and simple Postman `pm.test` / `pm.expect` checks become declarative assertions (never executed); OAuth2 client credentials imported from both (secret moved to `.env`); Thunder `baseUrl`, `formencoded` bodies, `clientName` exports and inherited folder tests; Postman `inherit` auth, v1 collections refused with a clear message, saved examples and folder scripts reported. Validated against 33 public, licensed, sanitized real-world sources (`test/fixtures/real/`).

### plainwire CLI (Go)

- New free `plainwire run` command line runner in `cli/` for the same `api/` request files, in the extension's tree order. Build with `cd cli && go build -o plainwire ./cmd/plainwire`.
- Variable precedence `--var` > `--var-from-env` > `.env.<env>` > `environments.json[env]` > `.env`. The process environment is never read unless named. Unresolved variables fail the request unless `--allow-unresolved`.
- Pass on expected status or any 2xx. Exit codes 0 (all passed), 1 (any failed), 2 (usage or configuration error). Reporters `table`, `json`, `junit` with `--output`.
- Security: `--allow-host` pins origins (including redirect targets) before sending; a note is printed when none is given. Same hardened sender as the extension (manual redirects max 10, secret headers stripped cross-origin, no https to http, http/https only, 50 MB cap, TLS always verified, 30s default timeout). `--verbose` masks secrets.
- `cli/scripts/build-dist.sh` cross-compiles linux, macOS and Windows binaries with SHA256SUMS.

## 0.1.0 - unreleased

First build.

- Security: first send to a new host asks first (QA finding 5). Send, Run Collection and running all requests resolve the final URL, and a modal dialog asks before sending to an origin not yet trusted in this workspace (Allow once, Always allow, Cancel). Only variable names are shown, never values. Trusted hosts live in workspace storage, not in the repo. Localhost, 127.0.0.1 and [::1] are trusted by default. New command **Plainwire: Manage Trusted Hosts** and setting `plainwire.confirmNewHosts` (default on, user-level only).

- Renamed from "Local API Client" to Plainwire before first release (extension ID, command IDs, settings and views now use `plainwire`).

- Requests stored as plain JSON files under `api/` (format version 1), folders as collections.
- Tree view with create, rename, delete, and automatic refresh on file changes.
- Webview request editor: method, URL, query params, headers, body (JSON, text, XML, form URL-encoded, multipart form, GraphQL), auth (none, basic, bearer), Send.
- Response view: status, time, size, headers, pretty-printed and highlighted JSON. In-memory history only.
- Environments in `api/environments.json`, `{{var}}` substitution, `.env` and `.env.<environment>` support, active environment picker.
- Thunder Client importer: exports, legacy, v3 split-file and v4 folder-tree local storage layouts.
- Postman importer: collection v2.0/v2.1 and environment files.
- Secrets found during import are moved to `.env` files and replaced with `{{VARIABLES}}`.
- Sequential collection runner with pass/fail on status code.
- cURL import (parse only, secrets moved to `.env`) and Copy as cURL.
- Security: writes confined to the api folder (symlinks, `..`, absolute paths, reserved Windows names); manual redirects that drop secret headers across origins and refuse https to http; http/https only; 50 MB decoded response cap; `__proto__`/`constructor` keys ignored in environments.
- Importer fixes: empty Thunder path params become `{{var}}` placeholders, Thunder folder `containerId` cycles no longer drop requests, empty Postman collection scripts are not counted.
- No account, no telemetry, offline.
