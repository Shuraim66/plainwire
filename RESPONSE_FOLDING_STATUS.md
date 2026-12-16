# Response folding + response panel basics — status

Base: 8548d84. Commits: d9312da (viewer, toolbar, Save, Copy headers, tests), README/CHANGELOG commit, this file.

## Counts
- TS: 1127 tests passed, 87 files (baseline given as 1119/87; +8 tests in `test/response-viewer.test.ts`). The 7 "Unhandled Rejection: Canceled" Monaco messages in the vitest run also appear on the unmodified tree (pre-existing, not from this work).
- Go CLI: 139 passed (unchanged).
- Lint clean, `npm run smoke` OK (48 commands).
- VSIX: plainwire-0.1.0.vsix, 40 files, 1.94 MB (2,030,883 bytes). Monaco folding was already in the bundle, so no size growth from the viewer.
- Isolated install: `code --user-data-dir $D/u --extensions-dir $D/e --install-extension plainwire-0.1.0.vsix` → `shuraim.plainwire@0.1.0`.

## 1. JSON folding — done
- Body tab Pretty view is a read-only Monaco editor (`createViewer` in src/webview/bodyEditor.ts): fold arrows always visible in the gutter, indentation folding (fast on big pretty-printed JSON), up to 20,000 fold regions.
- Buttons on the Body tab row: **Fold all**, **Unfold all** (Pretty only), **Find**, **Wrap** (toggle, remembered), then Pretty/Raw.
- Shortcuts (Monaco defaults, in the body): Ctrl+K Ctrl+0 fold all, Ctrl+K Ctrl+J unfold all, Ctrl+Shift+[ / ] fold/unfold block, Ctrl+F find. Shown in button tooltips.
- Pretty/Raw: each mode keeps its own folds + scroll for the same response; a new response (or a history pick) starts unfolded. Raw is plain text (no folding, Find + Wrap still there).
- Over 2 MB of text, or if Monaco failed to load, the old plain/highlighted view is used (Wrap still works there).
- XML and HTML responses get the same viewer with XML colouring and folding.

## 2. Response panel audit
Already present (verified in code): status, time, size, env, tests summary in the status bar; Headers tab; Tests tab; Script logs tab; history chips; Copy.

Added:
- **Save...** in the status bar: save dialog next to the request file, `<name>-response.<json|xml|html|csv|txt>`.
- **Copy** now copies what is shown (pretty text in Pretty, raw in Raw); hidden for errors/binaries.
- **Copy headers** on the Headers tab (`Name: value` lines; Set-Cookie stays masked as displayed).
- **Find** and **Wrap** (above).

Rejected:
- Save for binary responses: the host does not keep binary bytes (body is dropped for display), so a Save would write nothing useful. Would need send-path changes.
- Response search/filter by JSONPath: bigger feature; Find covers the basic need.
- Per-header copy buttons / cookies tab: Copy headers + the existing Cookies view cover it.
- Preview (rendered HTML) tab: needs a sandboxed iframe and CSP work; not small.

## 3. README / CHANGELOG — done (Features line + "Response folding" changelog section).

## GUI-unverified — retest steps (headless only so far; happy-dom tests use a fake viewer)
1. Send a request returning nested JSON (e.g. https://jsonplaceholder.typicode.com/users). Body tab: fold arrows in the gutter on every `{`/`[` line; click one, it collapses.
2. Click Fold all → everything collapses to the top level; Unfold all → expands.
3. Collapse a block, switch to Raw, then back to Pretty → the block is still collapsed. Go to Headers and back → still collapsed. Send again → unfolded.
4. Click Find → find widget opens in the body; Ctrl+F inside the body does the same.
5. Toggle Wrap off on a response with long strings → horizontal scroll; reload the panel → setting kept.
6. Save... → dialog proposes `<request>-response.json` next to the request; file content = Pretty text.
7. Headers tab → Copy headers → paste shows `Name: value` lines.
8. Large JSON (~1-2 MB): scrolling and Fold all stay responsive; >2 MB shows the plain view.
9. Dark/light theme switch: viewer follows the VS Code theme (same theme code as the body editor).
