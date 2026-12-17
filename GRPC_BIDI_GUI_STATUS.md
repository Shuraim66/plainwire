# gRPC client/bidi streaming in the GUI (2026-12-18)

Base 547cd00. Nothing pushed or published.

## Bug
After reinstall/reload, `Chat (bidi-streaming)` in the gRPC method dropdown was disabled with the hover "Client and bidirectional streaming are not supported yet". The engine (`src/grpc/session.ts`) and host (`editorPanel.ts` sets `streamInfo.clientStreaming`, handles `grpcWrite`/`grpcEnd`) have supported it since Window 4; the only gate was a leftover `disabled` + title in `grpcMethodSelect()` in `media/editor.js`.

## Fix
- `media/editor.js`: all methods selectable; option hover is the method kind (`unary`, `server-streaming`, `client-streaming`, `bidi-streaming`).
- Stale claims removed: `docs/COMPARISON.md` gaps list, `TODO.md` (client/bidi marked done; CLI runner etc. stays open). No other "not supported" text about client/bidi in src/media/README (importer auth "not supported yet" warnings are unrelated).
- CHANGELOG entry.

## Tests
- `test/webview-grpc.test.ts`: the dropdown test now expects Chat enabled with title `bidi-streaming` and no "not supported" text; new test selects Chat and a client-streaming `Upload` (both enabled), saves the selection, clicks **Invoke** (posts `connect` with Chat), then on an open client stream clicks **Send** twice (2 `grpcWrite`) and **End stream** (1 `grpcEnd`). Existing Send/End/unary-Cancel test still passes. Engine coverage stays in `test/grpc.test.ts` / `test/mcp-streams.test.ts`.
- vitest: 94 files, 1227 passed (1 new). The 7 "unhandled errors" are the pre-existing Monaco `Canceled` rejections. `tsc --noEmit`, eslint, `npm run smoke` clean.

## VSIX and isolated install
- `plainwire-0.1.0.vsix`, 40 files, 2.22 MB.
- `code --user-data-dir /tmp/pw-iso-Lc8H/ud --extensions-dir /tmp/pw-iso-Lc8H/ext --install-extension plainwire-0.1.0.vsix`; installed `media/editor.js` has 0 matches for "not supported yet" and the new option title.

## Retest
1. Install the VSIX, then **Developer: Reload Window** (a running window keeps the old webview script).
2. Open a gRPC request against a server with a bidi method; the dropdown shows `Chat (bidi-streaming)` enabled, hover says `bidi-streaming`.
3. Select it, Invoke: timeline shows "bidi-streaming call ... (the first message is sent now ...)"; the toolbar shows Send / End stream / Cancel.
4. Edit the Message, Send (or Ctrl+Enter) a few times; responses arrive in the timeline. End stream: status OK with "N sent, M message(s)".
5. Same with a client-streaming method: one response after End stream.
