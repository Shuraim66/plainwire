# Tree drag-move + MCP fresh-token masking (2026-12-18)

Base 9e0fe02. Nothing pushed or published.

## 1. Drag to move in the Requests tree
- `src/model/move.ts` (pure): `planMove` / `executeMove` / `movedPath`. A request keeps its file name, a folder its directory name. Refused: a folder into itself or a subfolder, the requests folder itself, targets outside the requests folder (symlinks resolved), a file/folder type clash. Already-there items are skipped quietly. Items inside a selected folder move with it. A same-name item (any case) is a conflict.
- `src/ui/treeDnd.ts`: `TreeDragAndDropController` (mime `application/vnd.code.tree.plainwire.requests`). Drop on a folder → into it; on a request → its folder; on empty space → top level. Conflicts get a modal: **Replace** (old item to the trash when possible, its tabs closed) or **Skip Conflicts**. Refused items are listed in a warning. The tree refreshes after the drop.
- Open tabs: `RequestPanel.onPathMoved` re-points every tab under a moved file/folder and reloads it. The webview stores the new path (tab restore works), and inherited `_folder.json` headers/auth are recomputed from the new location; sends use the new path.
- `src/extension.ts`: the view has the controller and `canSelectMany: true`.
- Tests `test/tree-move.test.ts` (10): planning, into-itself/descendant, outside/symlink, conflicts, overwrite, inherited settings after the move, tab path mapping, wiring.

## 2. MCP fresh-token masking
- `src/security/redact.ts`: `maskTokenShapes` / `maskTokenText` / `isTokenKey`. Masks JWTs anywhere and the values of token-named fields (`access_token`, `refreshToken`, `id_token`, `token`, `apiKey`, `client_secret`, `password`, `authorization`, ...) as object keys, inside JSON text (bodies, stream messages) and in form-encoded text. `token_type`, `tokenUrl`, `expires_in`, `sessionId` and similar are kept.
- `src/mcp/tools.ts`: every tool result goes through `maskTokenShapes` and then the value Redactor. The request panel does not call it, so it still shows responses as received.
- Tests `test/mcp-fresh-token.test.ts` (8): a planted, never-registered JWT, refresh token and API key in a login response, a form-encoded token response, run_collection, and a WebSocket stream (JSON message and plain text), plus key-shape and panel-unchanged checks.

## Counts
- vitest: 94 files, 1226 tests passed (18 new). The 7 "unhandled errors" are Monaco `Canceled` rejections from the webview tests and were there before this change. `tsc --noEmit`, eslint and `npm run smoke` are clean.

## VSIX and isolated install
- `plainwire-0.1.0.vsix`, 40 files, 2.22 MB.
- `code --user-data-dir /tmp/pw-iso-Yjo5/ud --extensions-dir /tmp/pw-iso-Yjo5/ext --install-extension plainwire-0.1.0.vsix` → `shuraim.plainwire@0.1.0`. The installed `dist/extension.js` has the tree drag mime type and `dist/mcp.js` has the JWT pattern.

## Retest
1. Drag a request onto another folder: the file moves, an open tab for it stays open, and its Headers tab shows the new folder's inherited headers.
2. Drag folder `a` onto `a/inner`: refused with a warning. Drag a request onto a folder that has a file with the same name: Replace / Skip Conflicts dialog.
3. Select several items (Ctrl/Cmd+click) and drag them together.
4. MCP: run_request on a login endpoint that returns `{"access_token":"eyJ...","token_type":"Bearer"}` → `access_token` is `<masked>` and `token_type` is kept. The same request in the panel shows the token.
