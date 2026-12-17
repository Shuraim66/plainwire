# Response unmasking + request tab restore (2026-12-18)

Base e360874. Commits: `bfa375b` (response panel unmasked), `8ff2d66` (tab restore), this status file.

## Counts
| | Baseline | Now |
|---|---|---|
| TS tests | 1150 / 88 files | 1157 / 90 files (all pass) |
| Go tests | 140 | 140 (all pass, unchanged) |
| Lint / typecheck | clean | clean |
| Smoke (`npm run smoke`) | OK | OK (48 commands) |

The 7 vitest "Unhandled Rejection: Canceled" errors come from Monaco's `Delayer.cancel`. They happen at baseline too and are not caused by this change.

VSIX: `plainwire-0.1.0.vsix`, 40 files, 2.21 MB. Isolated install worked: `code --user-data-dir /tmp/pw-iso-sj3F/ud --extensions-dir /tmp/pw-iso-sj3F/ext --install-extension plainwire-0.1.0.vsix`. The installed `dist/extension.js` contains the serializer and `keepRaw`, `package.json` has `onWebviewPanel:plainwire.request`, and `media/editor.js` has the state write. Nothing was pushed or published.

## 1. Response panel is not masked
- `executeRequest` takes a `keepRaw` option. When it is set, the result also carries `rawResponse` and `rawUrl`. Only the editor's Send path (`src/ui/editorPanel.ts`) sets it. The history entry posted to the panel uses the raw response, so Pretty, Raw, Headers (including Set-Cookie), Copy, Copy headers, Save, Find and the in-panel history show the original values.
- Still masked: MCP `run_request` and `run_collection`, runner and HTML/JUnit reports, CLI, the Activity log URL, script console logs, errors elsewhere, snippets and cURL copies, and the GraphQL schema fetch.
- Tests in `test/response-unmasked.test.ts` use a planted secret. It is visible in the raw response, headers, Set-Cookie and URL. Without `keepRaw`, `JSON.stringify(result)` has no secret. A source guard checks that `keepRaw` appears only once, in the editor, and never in MCP, the runner or the report code. The existing `test/mcp.test.ts` "response ... is masked" test still passes.

### Audit: other user-visible surfaces still masked (left as they are, for a decision)
- The live stream timeline (incoming WebSocket, SSE and Socket.IO messages, gRPC messages and metadata). The sessions take `sessionRedactor`, which is shared with outgoing-message masking.
- Tests tab "received" values for assertions and captures (docs/CAPTURE.md says this is intended).
- Script console output (counted as logs).
- The Headers tab "Auto-generated" list (Authorization and Cookie) and variable tooltips. These are the request side, not the response.
- The request headers editor was already plain.

## 2. Request tabs survive a window reload
- `registerWebviewPanelSerializer('plainwire.request')` is registered, and so is the `onWebviewPanel:plainwire.request` activation event.
- The webview stores the workspace-relative request file in its existing `setState` (next to activeTab, respTab, respMode, split and so on), so those settings come back too.
- `src/ui/restore.ts` accepts the path only if it is an existing `.json` whose real path is inside the requests folder. Otherwise the restored tab is closed. If a tab for the same file is already open, that one is revealed.
- The last response is not restored, because it is never written to disk.
- Tests in `test/tab-restore.test.ts` cover a valid path, a missing file, outside paths, `..` traversal, absolute paths, non-json, malformed state, a symlink pointing out, and the wiring. `scripts/smoke-activate.cjs` got a stub for the new API.

## GUI retest
1. Send a request whose response echoes a token or `.env` secret. Body, Raw, Headers and Set-Cookie should show the real value, and Copy and Save should write it. Then ask MCP `run_request` for the same request: it should still return `<masked>`.
2. Open 2–3 request tabs and switch one to the Body tab. Run Developer: Reload Window. The tabs should come back with their files and sub-tabs. Delete one file and reload again: that tab should close.
