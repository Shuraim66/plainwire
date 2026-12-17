# Plainwire TODO

## Product (after launch)
- [x] **Load testing for the CLI** (`plainwire load`, post-launch 9). Pro candidate.
- [x] Load: extension UI (GUI pass 2): Load Test panel with live chart.
- [ ] Load: ramp-up stages, per-request breakdown, thresholds (fail if p95 > X), HTML output; export the panel's report to JSON; optional trusted-host list for load (today confirmed per run).
- [x] WebSocket + SSE requests in the extension (launch polish 4).
- [ ] WebSocket/SSE: assertions on messages; CLI support (today SKIPPED); saved message drafts list; SSE auto-reconnect option.
- [x] OpenAPI 3.0 / 3.1 import (launch polish 5).
- [ ] OpenAPI: multiple examples as separate requests; expected status/response assertions from `responses`; local multi-file specs with explicit opt-in for sibling `$ref` files; re-import sync (queue C11).
- [x] Variable chaining / capture (post-launch 1).
- [ ] Capture: regex/body-text source; persisting captured values to an environment on request (explicit, never secrets); capture from WebSocket/SSE messages.
- [x] gRPC phase 1: unary + server streaming, proto files + reflection (post-launch 3).
- [x] gRPC client and bidirectional streaming (engine Window 4; GUI method picker enabled 2026-12-18).
- [ ] gRPC phase 2: CLI runner support (google.golang.org/grpc), assertions on responses, mTLS client certs, `grpc-web`, dedupe the protobufjs v7 copy pulled in by @grpc/proto-loader (~108 KB).
- [x] Socket.IO on WebSocket (post-launch 4).
- [ ] Socket.IO / gRPC: auto-generated headers list (engine.io handshake headers and query, HTTP/2 + gRPC headers); Socket.IO binary arguments as decoded text / hexdump like WebSocket.
- [ ] Socket.IO: emit with acknowledgement, `auth` handshake payload, multiple/binary arguments, CLI execution.
- [x] Import preview step (post-launch 5).
- [x] Licensing code: offline Ed25519 keys, Paddle fulfillment helpers (post-launch 12).
- [ ] Licensing (needs Shuraim): generate the production key pair offline and add the public key; Paddle account, products/prices and webhook secret; host the issuer and email delivery; decide what Pro gates.
- [ ] Manual GUI check of post-launch 12: Enter License Key password box, error on invalid key, License Status text, Remove.
- [x] OpenAPI sync: re-import diff, update without clobbering (post-launch 11).
- [ ] OpenAPI sync: sync environments from servers, per-conflict "take spec" action, CLI command, remember the spec path per collection.
- [ ] Manual GUI check of post-launch 11: folder context menu entry, collection quick pick, preview in output, Apply Sync modal, tree refresh after added files.
- [x] Mock server from request files / OpenAPI (post-launch 10).
- [ ] Mock: response templating (path params, request fields), several examples per request, request validation against OpenAPI, CLI `plainwire mock`, auto-reload on file change.
- [x] Data-driven iterations, parallel runs, HTML reports (post-launch 8).
- [ ] Data runs: per-iteration environment switching, data file path stored per folder, `--data` sheets (xlsx) only if asked, HTML report charts.
- [x] GraphQL schema explorer and autocomplete (post-launch 7).
- [ ] GraphQL: schema from a local SDL / introspection JSON file, variables JSON autocomplete, hover docs, CLI schema fetch, schema-aware assertions.
- [x] AWS SigV4, Digest auth, client certificates / mTLS (post-launch 6).
- [ ] SigV4/Digest/mTLS: support on WebSocket, SSE, gRPC (mTLS) and Socket.IO; Digest `auth-int`, `SHA-512-256`, `userhash`; re-sign on same-origin redirects; cURL import of `--digest` / `--aws-sigv4` / `--cert`; Thunder Client AWS/NTLM import; NTLM auth.
- [ ] Import preview: per-item include/exclude checkboxes, choose a target folder from the preview.
- [x] OAuth2 authorization code + PKCE (post-launch 2, loopback redirect).
- [ ] OAuth2: device code grant (would let the CLI sign in), token revocation on clear, OpenID Connect discovery (`.well-known`) to fill URLs.
- [ ] Assertions: JSONPath wildcards/filters, numeric comparisons (greater/less than), regex match - only if asked for.
- [x] Multipart file fields and file body type (launch polish 3).
- [ ] Snippets: more languages (Python httpx, C#, Java) if asked; cURL export of basic auth with `{{vars}}` still base64-encodes the placeholder text (use the other languages or `-u`).
- [ ] Per-request TLS off for OAuth2 token endpoints (today token requests always verify).
- [ ] Thunder per-request settings import (no per-request SSL/redirect fields seen in exports).
- [ ] Response JSONPath filter.
- [ ] Cookie jar: public-suffix list (today a Domain attribute only needs a dot and a host match); CLI persistence across runs (`--cookie-jar <file>`) if asked; CLI `__Secure-`/`__Host-` prefix enforcement (Go stdlib jar does not do it).
- [x] Body editor: GraphQL syntax highlighting (post-launch 7, cm6-graphql).
- [ ] Body editor: optional block-on-invalid-JSON setting.
- [ ] Body editor (Monaco): GraphQL variables JSON autocomplete from the operation; hover docs for GraphQL fields; YAML/HTML body modes only if asked.
- [ ] Auto-generated headers: show them for SSE / WebSocket / Socket.IO / gRPC too (today HTTP only); CLI parity (the Go CLI sends `Go-http-client/1.1` and Go's own defaults, not `Plainwire/x`).
- [ ] Timing waterfall (DNS, TLS, TTFB, download) - needs real timing data from the HTTP layer first; today only total time exists.

## Validation
- [ ] GUI screenshots for README (needs a display; placeholder section removed until they exist).
- [ ] Manual GUI check of the Monaco fix (MONACO_FIX_STATUS.md): editor loads in the real webview (no textarea), JSON/XML/GraphQL highlighting, theme switch light/dark/high contrast while open, squiggle + hover message + status line for the Opensearch sample in JSON and XML, Format button and Shift+Alt+F (one undo step), Ctrl+Enter sends, `{{var}}` colour, save/dirty state, editor height growth, GraphQL autocomplete after Fetch schema; Headers tab Auto-generated section (collapse state kept, overridden rows struck through, masked Authorization/Cookie) against the Opensearch collection.
- [ ] Manual GUI check of launch polish 2: body editor (highlighting, line numbers, validation line, Format, Content-Type line, mode switching, theme colours light/dark, Ctrl+Enter sends from inside the editor), Cookies button / Manage Cookies quick pick (reveal, edit, delete, clear all), SecretStorage persistence across a VS Code restart.
- [ ] Manual GUI check of launch polish 3: Multipart table (Text/File select, Choose file picker, path stored relative), File body mode, outside-workspace confirm modal, Settings tab network section + TLS OFF banner/marker, response "TLS verification was OFF", runner banner, Code button quick pick + Open in Editor. Insecure send relies on Node's global undici Agent class; confirm it works inside the VS Code extension host (fails closed with a clear message if not).
- [ ] Manual GUI check of launch polish 4: WS/SSE method picker scheme flip, Connect/Disconnect, unresolved-variable modal, Message tab Text/JSON + Format, Ping, timeline filter/copy/clear, timeline restore after webview reload, TLS OFF marker, tree WS/SSE badges.
- [ ] Manual GUI check of post-launch 1: Tests tab capture table (validation note, Secret checkbox, Add/remove), response Tests view capture lines, Captured Variables quick pick + Clear, mid-run host prompt for a captured host.
- [ ] Manual GUI check of post-launch 2: grant selector, Authorization URL / Redirect URI / PKCE fields, browser opens via openExternal (URL not double-encoded), real provider sign-in (e.g. a local Keycloak or a test GitHub OAuth app), refresh after VS Code restart, Clear OAuth2 Tokens.
- [ ] Manual GUI check of post-launch 3: gRPC method picker (URL scheme flip), gRPC tab fields + Load methods table + datalists, Message tab JSON, Invoke/Cancel, timeline for unary/streaming/error, TLS OFF marker, tree RPC badge; against a real server (e.g. grpcb.in over TLS).
- [ ] Manual GUI check of post-launch 4: Socket.IO method picker (scheme kept), Emit tab event field validation, Emit with Text/JSON/empty, Settings path field, timeline event names, tree SIO badge; against a real server over TLS.
- [ ] Manual GUI check of post-launch 5: Import preview panel layout light/dark, Import/Cancel buttons (disable after click), closing the panel cancels, report replaces the preview in the same panel.
- [ ] Manual GUI check of post-launch 10: Settings tab Mock response section (checkbox, status, delay, headers table, body editor), Start Mock Server quick picks and port box, output channel route list, status bar item stop, a browser front end on localhost calling the mock (CORS).
- [ ] Manual GUI check of post-launch 8: Run Collection with Data / Iterations quick pick and input boxes, runner panel `#n` labels and progress total, Export HTML Report notification + save dialog, report rendering light/dark in a browser.
- [ ] Manual GUI check of post-launch 7: Fetch schema button and status, autocomplete popup colours light/dark, inline lint tooltip, Explorer layout (full width under the editors), field insert at cursor, type navigation and back, search focus kept while typing, cached schema after reopening; against a real server (e.g. countries.trevorblades.com or a local Apollo server).
- [ ] Manual GUI check of post-launch 6: Auth tab Digest and AWS SigV4 fields, Settings tab Client certificate section (PEM/PFX switch, Choose file buttons, invalid-combination note), outside-workspace dialog wording for certificates; against a real AWS API Gateway / S3 endpoint and a real mTLS server.
- [ ] Manual GUI check of launch polish 1: Send-anyway modal, Copy as cURL button, guided environment creation.
- [x] CLI: plain-language network error headlines (launch polish 3).
- [ ] macOS / Windows binary smoke tests for the CLI.

## Release (Shuraim)
- [ ] Capture the 5 README screenshots listed in the README comment; confirm galleryBanner colour.
- [ ] Re-check docs/COMPARISON.md competitor cells on release day; set the CHANGELOG 0.1.0 date.
- [ ] Dedupe protobufjs and consider dropping google-protobuf (~340 KB of bundle).
- [ ] Publisher accounts (VS Code Marketplace, Open VSX).
- [ ] GitHub repo + push.
- [ ] Paddle setup.
- [ ] Homebrew / Scoop packages after first release.

## GUI pass 2 (2026-12-16)
- [ ] Manual GUI check of GUI pass 2 (list in GUI2_FIX_STATUS.md "Manual checks for Shuraim"): Environments view, add-variable flows, .env refresh, Swagger/relative server import, path params, protocol selector, multipart table, WS binary/handshake, auto headers, Load Test panel, themes.
- [ ] Add Variable from a {{var}} inside the Monaco body editor (today: URL Ctrl+click, links under the URL, Send prompt).
- [ ] Copy as cURL / snippets: substitute request path param values.
- [ ] Share the create-environment flow between Switch Environment and the Environments view.
