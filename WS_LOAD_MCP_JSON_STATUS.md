# WebSocket load test + MCP stream_send JSON: status (2026-12-18)

Base: `e08f381`. One commit per item. Nothing pushed or published.

| # | Item | Commit | State |
| - | --- | --- | --- |
| 1 | MCP `stream_send` accepts JSON | `9428930` | Done |
| 2 | WebSocket load test in the Load panel | `ad51772` | Done |

## 1. MCP stream_send JSON
- `message` can be a string or a JSON object/array. `json: {...}` (object or array) is an alias; passing both is refused. `json: true/false` keeps its Socket.IO meaning.
- WebSocket: objects and arrays are sent as `JSON.stringify` text. Before this, `{"action":"subscribe"}` failed with "message (a string) is required".
- Socket.IO: objects and arrays are sent as a JSON payload. gRPC: an object is the request message; arrays are refused.
- Secret variables are refused on the serialized text, so `{"token":"{{TOKEN}}"}` and nested values are caught, same as strings. Non-string scalars (such as `5`) are refused.
- Tests: `test/mcp-streams.test.ts`, "stream_send JSON messages" (4 tests: Bets-style subscribe echo, arrays, json alias with `{{http}}`, nested secrets, shapes, Socket.IO payloads, gRPC json alias and arrays).

## 2. WebSocket load test
- Engine: `src/load/wsEngine.ts` (uses `ws`, no vscode). Virtual users are connections. Fixed, ramp, spike and peak profiles are reused from `src/load/profile.ts`. A 50 ms control loop opens connections toward the target (at most 100 a second) and closes extras with code 1000.
- Messages: the template is sent every send interval per connection. `{{env vars}}`, `{{$uuid}}`, `{{$timestamp}}`, `{{$randomInt}}`, `{{$vu}}` and `{{$iteration}}` (message number on that connection) are fresh per message.
- Echo matching (optional): a received message equal to or containing a pending sent message is its echo. A message with no echo within the timeout (default 5 s) is an error. Latency is the echo time, or the connect time with echo off.
- Report and samples extend LoadReport and LoadSample (`kind: 'websocket'`, `ws` stats, `received`, `recvRate`, `disconnects`), so the chart, History reopen and Compare are reused.
- Panel (`src/ui/loadPanel.ts`, `media/load.js`): WebSocket mode for a single WebSocket request. It has connection-worded fields, a send interval, the message template (prefilled with the saved message or a `{{$uuid}}` ping), echo and echo timeout. Cards: connections, messages sent, received, msg/s sent and received, errors, disconnects, echo or connect p95. Details show close codes and top errors.
- Gate and caps: loopback runs directly; other hosts need the modal confirmation; more than 100 connections always asks. Caps: 1000 connections, 10 min, 1000 msg/s in total (token bucket with a 100 ms burst; sends over the cap are skipped and counted), 1M messages, 64 KB template. A warning appears when connections times the rate would exceed the cap. Stop and panel close shut every connection cleanly. Client certificates are refused.
- Entry points: the editor **Load Test** button now appears on WebSocket requests, and the tree context menu allows `request.ws`.
- Out of scope (documented): Socket.IO, SSE and gRPC load. Folder runs still skip streaming requests.
- Bug fixed during development: a burst-1 slot at the 1000 msg/s hard cap starved connections that ticked in the same millisecond. It is now a token bucket.
- Tests: `test/load-ws.test.ts` (9 tests against a real local ws server), plus additions to `load-panel.test.ts`, `webview-load.test.ts`, `curl-protocols.test.ts` and `load-history.test.ts`.

## Counts
- Vitest: 91 files, 1199 tests, all passing (baseline before this work: 1176). `tsc --noEmit` and `eslint src test` are clean. The timing-based `load-ws` suite passed on 3 consecutive runs.
- VSIX: `plainwire-0.1.0.vsix`, 40 files, 2.22 MB (`vsce package --no-dependencies`).
- Isolated install: `code --user-data-dir /tmp/pw-iso-bqNu/ud --extensions-dir /tmp/pw-iso-bqNu/ext --install-extension plainwire-0.1.0.vsix`. `--list-extensions` shows `shuraim.plainwire@0.1.0`. The installed `dist/extension.js` contains the WebSocket load engine and panel; `dist/mcp.js` contains the new stream_send handling; `media/load.js` contains the WebSocket UI; `media/editor.js` contains the WebSocket Load Test button.

## Not done / manual retest
- No GUI click-through in a real VS Code window. Steps: open a `ws://` request against a local echo server, click Load Test, set 10 connections, 200 ms interval and Expect echo, then Start. Check that the cards and chart update, that Stop closes every connection (the server sees 1000), and that the run reopens from History and appears in Compare.
- MCP: from an agent, `stream_send { sessionId, message: {"action":"subscribe"} }` on a WebSocket session should echo JSON text.
