# Post-launch 4 - Socket.IO on WebSocket: status

Result: PASS for the code, automated tests against a local socket.io server (including TLS), the bundled-runtime check, docs and VSIX. A manual GUI check is still open (TODO, Validation).

## Delivered

- Format:
  - `protocol: "socketio"` with an optional `socketio { path?, event? }`. The body (none/text/json) is the emit draft. URL `http(s)://` or `ws(s)://`, and the path is the namespace.
  - Validation covers the path shape, the event name (1-200 chars, one line, not reserved), the body type, and `socketio` only with protocol socketio.
  - TS and Go messages are identical, covered by 13 new cases in `test/fixtures/parity/protocol.json`. Spec: docs/SOCKETIO.md.
- Engine `src/stream/socketio.ts` (no vscode import), on socket.io-client:
  - WebSocket transport only, `upgrade: false`, `reconnection: false`, `forceNew` / no multiplexing.
  - Headers and auth via `extraHeaders`, `rejectUnauthorized` from Verify TLS, `maxPayload` 16 MB, no permessage-deflate, and a connect timeout from Settings.
  - `onAny` puts every server event (name and JSON args, binary as a size) into the shared timeline. Everything is redacted.
  - Emit with reserved-name and payload checks. Middleware errors are shown as `connect failed`.
- Extension:
  - Connect goes through the existing path: host gate on the literal origin, unresolved check, `prepareStream` (auth, secrets registered).
  - `sioEmit` substitutes `{{VARS}}` in the event name and draft, blocks unresolved ones, and registers secrets.
  - The library is loaded lazily via `import()`.
- Webview:
  - Socket.IO in the method picker. An Emit tab with an event field, a Text/JSON draft and an Emit button.
  - A Settings Path field, plus timeline labels and filters as for WebSocket.
  - Everything is rendered with `h()` / textContent.
- Runner, CLI, tree, snippets: Run Collection and `plainwire run` report SKIPPED (method `SIO`) and never connect. Tree badge `SIO` (new SVGs). cURL and snippets refuse with a clear message.

## Evidence

- `tsc --noEmit`, `npm run lint`: clean. `npm run smoke`: SMOKE OK (21 commands).
- `npx vitest run`: 34 files, 602 tests passed (up from 575). 14 are in test/socketio.test.ts against a real local `socket.io` 4.8.4 server:
  - URL/namespace/query/path parsing, event-name and payload checks, arg rendering with masking and the binary size.
  - Schema round-trip, cURL refused, origins, and `prepareStream` scheme handling.
  - The runner skips with 0 server handshakes.
  - Connect: the server saw transport `websocket` and the `Authorization` header; the query reached the handshake.
  - Emit of object, text and no-arg payloads was echoed back, and the secret is masked in every timeline entry.
  - Reserved emit is refused; there is no emit after close.
  - Namespace from the URL path; server-side disconnect reported.
  - Middleware rejection reported with exactly one handshake (no reconnect); wrong path and closed port reported.
  - A self-signed HTTPS server is refused by default and connects only with verifyTls false.
- Bug found by the tests and fixed: the binary size of a Buffer view was read from the pooled ArrayBuffer (8192 bytes) instead of the view's byteLength.
- Bundled runtime check: `src/stream/socketio.ts` bundled and minified with esbuild into `/tmp/pwsio/sio.js` and run under plain node against a local server. Output: `open ... (Socket.IO, namespace /, path /socket.io, id ...)`, `sent hi {"a":1}`, `received echo "hi", {"a":1}`.
- `cd cli && go vet ./... && go test -count=1 ./...`: 10 packages ok. TestSocketIOSkippedNeverContacted: the local server saw 0 requests, Skipped=1, method SIO.
- `npm audit --omit=dev`: 0 vulnerabilities.
- VSIX: `vsce package --no-dependencies` gives 550.46 KB, 35 files (was 524.64 KB, 33). Installed into an isolated profile (`/tmp/pw-iso9`); `--list-extensions` shows shuraim.plainwire@0.1.0, and the installed copy contains the SIO icons and the bundled client.

## Dependency choices and size

| Library | Version | License | Minified in bundle |
| --- | --- | --- | --- |
| socket.io-client | 4.8.4 | MIT | 14.3 KB |
| engine.io-client | 6.6.9 | MIT | 23.7 KB |
| socket.io-parser / engine.io-parser | 4.2.x / 5.2.x | MIT | 6.1 + 2.8 KB |
| xmlhttprequest-ssl (polling transport, never used: websocket only) | 2.1.3 | MIT | 7.7 KB |
| debug, ms, @socket.io/component-emitter | | MIT | 9.6 KB |
| socket.io (dev only, tests) | 4.8.4 | MIT | 0 |

The total is about 64 KB minified. The WebSocket layer reuses the already bundled `ws`. The VSIX grew by about 26 KB compressed. Alternatives were rejected: a hand-written Engine.IO/Socket.IO framing over `ws` (against the directive to prefer maintained libraries), and `socket.io-client` v2 (unmaintained, protocol v3/v4 incompatible). Bruno, Yaak and Kreya public docs were not needed for this item. The design follows the Socket.IO client API docs.

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- No GUI check (no display). The manual check is listed in TODO.
- No ack callbacks, no `auth` handshake payload (headers cover most servers), one argument per emit, no binary emit, and no long-polling fallback. A server that disables the websocket transport cannot be reached.
- CLI execution, plus assertions and captures on Socket.IO events, are not done.
