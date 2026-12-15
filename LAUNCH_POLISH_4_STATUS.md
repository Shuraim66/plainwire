# Launch polish 4 - WebSocket + SSE: status

Result: PASS (code, tests, docs, VSIX). Manual GUI check still open (TODO.md, Validation).

## Commits

- 815a2b9 core: additive `protocol` field (websocket/sse) in schema v1 with TS/Go parity fixture; ws-based WebSocket session; fetch-based SSE session; secret masking in timeline; ws/wss host gate; runner + CLI SKIPPED; tree badges; local-server tests.
- 293c9a5 editor: WS/SSE method picker, Connect/Disconnect, Message tab, Ping, settings, live timeline (createElement/textContent only), 2000-entry in-memory timeline restored on reload, SSE cURL `-N`.
- a9a3f6c importers: Postman/Thunder `ws://`/`wss://` items -> WebSocket (subprotocol header moved, non-GET method / non-text body / assertions dropped and warned); GET `Accept: text/event-stream` -> SSE. The dirty diff left by the interrupted session was reviewed before commit (two one-line call sites + new `src/importers/stream.ts`) and covered by new tests.
- docs commit (this file, README "WebSocket and SSE" section + importer note, CHANGELOG "Launch polish 4", TODO).

## Evidence

- `npm run typecheck`: clean. `npm run lint`: clean.
- `npx vitest run`: 29 files, 514 tests passed (includes test/stream.test.ts with local ws/SSE servers: echo, subprotocol, auth header, host gate, masking, SSE events; test/stream-import.test.ts with 4 importer mapping tests incl. schema round-trip).
- `cd cli && go vet ./... && go test -count=1 ./...`: 10 packages ok, 86 top-level tests passed (`-v | grep -c '^--- PASS'`).
- `npm run smoke`: 19 commands registered, SMOKE OK.
- No external network in any test.

## Dependency choices

| Library | Use | License | Notes |
| --- | --- | --- | --- |
| ws 8.23.2 | WebSocket client in the extension | MIT | Bundled by esbuild; optional native addons `bufferutil` / `utf-8-validate` left external (ws loads them only if present). |
| SSE | Node fetch + own spec-conformant line parser | - | No library: the SSE wire format is tiny and the parser is tested against the spec cases. |

## VSIX

`npm run package` -> `plainwire-0.1.0.vsix`, 31 files, 235.23 KB (run 3: 208.37 KB; +27 KB mostly ws). Isolated install (`code --user-data-dir /tmp/pw-iso4/ud --extensions-dir /tmp/pw-iso4/ext --install-extension`): listed as `shuraim.plainwire@0.1.0`; installed `dist/extension.js` contains the WS/SSE code. No `.map`, `src/` or `test/` in the package.

## Model split

- Runs that wrote 815a2b9 / 293c9a5: Opus 5.5 coordinator (see opus55-launch-polish-4.log / queue logs).
- Finish (importer tests, docs, status, packaging): Opus 5.5 coordinator solo. No subagents.

## Gaps

- Manual GUI check not done (no display in this environment).
- No assertions on WebSocket/SSE messages; CLI skips WS/SSE (reported SKIPPED, never connects); no Socket.IO (queue item C4); no SSE auto-reconnect.
- Postman's native WebSocket requests are not in collection exports, so they cannot be imported; only ws:// URLs on HTTP items are mapped.
