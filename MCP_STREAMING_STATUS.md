# MCP streaming status

Started from HEAD 3b09b84. Commits (none pushed or published):

| Commit | Item |
|---|---|
| a4a49d9 | Extension MCP stream tools + session manager + SSE hop gate + tests |
| cdfbed3 | Go CLI MCP: streaming requests point to the extension's stream tools + test |
| 869691e | Docs: README (feature list, MCP section), Set up MCP message, Marketplace description, CHANGELOG + README/tool-list test |
| (this file) | Status |

## Counts

| Suite | Baseline | Now |
|---|---|---|
| TS (vitest) tests | 1127 passed / 87 files | **1150 passed / 88 files** (+23 in `test/mcp-streams.test.ts`; `test/mcp.test.ts` updated for 10 tools) |
| Go top-level tests | 139 | **140** (+`TestStreamingRequestsPointToExtension`) |

- The 7 "Unhandled Errors" (Monaco `CancellationError`) reported by vitest also appear at baseline with the same count. They are not from this work.
- `test/grpc-extras.test.ts` (gzip/deflate `flag`) failed once in one full run under load and passed on every rerun, including the baseline. It is a pre-existing flake and was not touched.
- `tsc --noEmit` and `eslint src` are clean. `gofmt -l` flags `cli/internal/build/build_test.go`, which was already flagged before this work.

## VSIX

- `plainwire-0.1.0.vsix`: **2,311,578 bytes** (was 2,030,883, so +280,695 bytes, about +274 KB).
- Why: `dist/mcp.js` (1,675,379 bytes uncompressed) now bundles the editor's existing stream engines: `ws`, `socket.io-client`, `@grpc/grpc-js`, `protobufjs` and the reflection client. **No new dependencies.**
- Isolated install: `code --user-data-dir /tmp/pw-iso-ooLk/ud --extensions-dir /tmp/pw-iso-ooLk/ext --install-extension plainwire-0.1.0.vsix` installed cleanly. A stdio smoke test against the **installed** `dist/mcp.js` (script `/tmp/pw-iso-ooLk/scripts/smoke.js`) produced:
  - `tools/list` returned 10 tools.
  - WebSocket: open, send, then read gave `hi <masked> | ping | echo ping`. `{{TOKEN}}` in a send was refused. Close worked.
  - gRPC bidi (`Chat`): `{"n":10} {"n":40} status OK`.
  - The planted `.env` secret did not appear in any response.
  - After stdin ended, the server exited with code 0 (sessions disposed).

## What was built (extension MCP server)

New file: `src/mcp/streams.ts` (`StreamManager`). It is wired into `src/mcp/tools.ts` and `src/mcp/server.ts` and reuses `prepareStream`, `WsSession`, `SseSession`, `SioSession` and `GrpcSession` unchanged. The only engine change is an optional per-hop `checkHop` callback on `SseSession.connect`, which the editor does not use.

| Tool | Does |
|---|---|
| `open_stream { path, environment?, message?, waitMs? }` | Connects a saved websocket/sse/socketio/grpc request. gRPC: unary, server, client or bidi; `message` overrides the first request message. Returns `sessionId` (`pws_` + 96 random bits), state and first events. |
| `stream_send { sessionId, message?, event?, json?, end? }` | WS text; Socket.IO event (default event: the request's, else `message`); gRPC client/bidi message, `end: true` half-closes. SSE is refused (receive-only). |
| `stream_read { sessionId, after?, waitMs?, max? }` | Events after a cursor (default: unread), `nextCursor`, `more`, `missed` (dropped by the cap), `dropped`. Waits up to `waitMs` for a new event or close. |
| `stream_close { sessionId }` | Graceful close; returns unread events; forgets the session. |
| `list_streams` | Sessions (state, unread, idle expiry) and the limits. |

Limits (defaults in `DEFAULT_STREAM_LIMITS`): 8 sessions (a closed session is evicted to make room; if all are live, the open is refused); 500 events kept per session, oldest dropped and counted; 8 KB of text per event; 30 s maximum wait per call; 5 min idle expiry (closed and forgotten); 30 min lifetime (closed, still readable); 1 MB maximum send. All sessions are disposed when stdin ends or closes. Timers are unref'd.

## Security review (done by me, solo)

- **Host gate**: `hostAllowed` (loopback plus `.plainwire/mcp.json` `allowedHosts` plus `--allow-host`) is checked on the final prepared URL after `{{vars}}` and auth, **before** any socket opens. The tests check that the WS server sees zero connections when a host is refused.
  - SSE: every hop, including the first, goes through `checkHop`. Off-host redirects are refused; same-host redirects are followed.
  - WebSocket: `followRedirects: false`. Socket.IO uses only the websocket transport with no reconnection.
  - gRPC: reflection and calls go only to the gated `grpc(s)://` origin.
  - The OAuth2 token request uses the gated sender.
  - ws/wss/grpc/grpcs/http/https are separate origins. No tool reads or writes the allowlist.
- **Secret masking**: each event's text, SSE event name and id, Socket.IO event name and target URL are redacted when stored. Every tool result, errors included, is redacted again as serialized JSON in `PlainwireTools.call`. Hexdumps are never returned, because the ASCII column could carry a secret. Planted `.env`, secret-env and message secrets are asserted absent from **every** result in the test file (`caller()` checks all three on each call).
- **Found and fixed during review**: an agent could use `stream_send "{{TOKEN}}"` to move a `.env` secret onto the wire to an allowlisted host. Messages written by the agent (stream_send text and event name, and the gRPC `message` override) now refuse any variable that looks secret or whose value is a registered secret. Saved request bodies are unchanged.
- **Path containment**: `open_stream` uses the existing `inApi`, which rejects absolute paths, `..`, symlinks out of the folder and `environments.json`. `.proto` files and imports stay inside the workspace (`loadProtoFiles`). mTLS files are read with `makeFileReader(root, () => false)`, i.e. workspace only with no prompt.
- **Resources**: session count, event, text, wait and send caps are listed above. The per-event text cap is applied after redaction. A secret first registered after an event was stored and truncated could survive as a partial prefix. This is low risk (secrets are registered before every call and on connect), but noted.
- **Not run for streams over MCP**: pre/post scripts and pre-run requests (documented). The proxy applies to SSE only, the same as the editor.
- **Blocking**: the stdio server handles calls one at a time, so a `stream_read` with `waitMs` blocks other calls for at most 30 s. This is documented through the cap.

## Go CLI MCP: not feasible this session (documented)

The CLI has no WebSocket, SSE, Socket.IO or gRPC client and reports streaming requests as SKIPPED. Matching the extension would need new Go dependencies:
- `gorilla/websocket` or `nhooyr/websocket`
- `google.golang.org/grpc` plus `jhump/protoreflect` for dynamic `.proto` files and reflection
- a Socket.IO v4 client, which has no maintained MIT/Apache/BSD Go option

That is four new protocol stacks to audit, not reuse. Done instead: `run_request` on a streaming request returns an error naming the extension's stream tools. This is tested, the test checks it never connects, and the README says so.

## Retest steps

**Agent (Claude Code / Cursor / VS Code)**: these steps are GUI/agent-unverified by me, since I did not drive a real agent client.
1. Install the VSIX, open a workspace, click **Set up MCP** (plug icon) and pick a client. The notification should now list the stream tools. Restart the client.
2. Ask the agent to `list_streams`. It should get limits and no sessions.
3. Save a WebSocket request to a loopback echo server (for example `npx wscat -l 8080`, request `ws://127.0.0.1:8080`). Have the agent `open_stream`, then `stream_send "hello"`, then `stream_read {waitMs: 2000}`, then `stream_close`.
4. Add `TOKEN=xyz` to `.env` and use `Bearer {{TOKEN}}` auth. Make the server echo headers. `xyz` must never appear; you should see `<masked>`. Ask the agent to send `{{TOKEN}}`; it must be refused.
5. Point a request at `wss://echo.websocket.org`. It should be refused (host gate). Add `"allowedHosts": ["wss://echo.websocket.org"]` to `.plainwire/mcp.json` and it should connect.
6. gRPC: a bidi method from the repo's `test/fixtures/grpc/protos` (or a reflection server). Run `open_stream`, then `stream_send {message:{...}}`, then `stream_send {end:true}`, then `stream_read` until `status OK`.
7. SSE: a request whose server redirects off-host should show `Refused (host gate)` in its events.
8. Leave a session idle for more than 5 min. `stream_read` should then say "Unknown or expired".

**Automated**: `npx vitest run test/mcp-streams.test.ts test/mcp.test.ts`, `cd cli && go test ./internal/mcp/`, and the smoke script above: `node /tmp/pw-iso-ooLk/scripts/smoke.js <installed dist/mcp.js> /tmp/pw-iso-ooLk/ws`.
