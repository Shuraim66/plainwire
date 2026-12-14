# Design implementation status

Source: approved mockups in ~/products/plainwire-design (read-only, not edited).
Work split across parallel subagents (editor panel / tree + runner / import report), shared CSS system, pure variable-token logic, integration and verification done by the lead agent.

**GUI: NOT RUN.** No display available here. Every webview has been checked only through unit tests of the generated HTML and its pure logic, plus activation smoke tests. Nothing has been inspected visually, including layout switching, drag, and how the URL highlight overlay lines up.

## Shared
- `media/base.css`: all colors via `var(--vscode-*)` with fallbacks; light / high-contrast-light variants (`body.vscode-light`); 2px radii, 1px borders, method colors as text, teal only on `.btn` (Send), active sub-tab underline and resolved variables.
- `src/model/varTokens.ts`: `tokenize`, `unresolvedVars`, `unresolvedLine`, `describeVars` (secret-looking names get a masked tooltip preview and their values never leave the extension host). Tested in `test/varTokens.test.ts`.

## request-editor.html + response-view.html -> editorPanel.ts, media/editor.{js,css}
Implemented:
- One panel with the request on top and the response below. It switches to side by side when the panel is wider than 1100px. The split can be dragged or moved with the arrow keys, and the ratio is saved.
- URL bar: method select with the method in its color, URL highlight overlay (resolved teal, unresolved red), and a tooltip per variable (non-secret value, mask for secret-looking names, "not defined in env" when missing). It also has the env button, Send (teal), and Save.
- A single meta line "N unresolved variable(s): names" covering the URL, enabled params and headers, the body, and auth.
- The workspace-relative file path under the URL bar; clicking it opens the file.
- Sub-tabs Params / Headers / Body / Auth / Settings with counts; Params and Headers counts are enabled rows.
- KV tables: an enable checkbox per row, disabled rows struck through (kept in the file as `enabled: false`), a ghost row that adds a new row, and delete on hover.
- Body types from the schema only: none, JSON, text, XML, form, multipart (text fields), and GraphQL (query and variables split). Auth: none, basic, bearer. Expected status stays in Settings.
- Response status bar: status, total time, size, env and the variables that were unresolved when sent, plus a Copy button. Body and Headers tabs; Pretty/Raw toggle with JSON coloring built with createElement/textContent.
- History: a per-request horizontal strip, newest first; click to load.

Deferred:
- Git state under the URL bar: no cheap existing API, so it is not invented; the file path only.
- Timing waterfall: only total time exists.
- JSONPath filter and fold markers.
- Tests/assertions tab.
- OAuth2 / API-key auth, file body type, multipart file fields.
- Copy-as-cURL button in the response bar: it would add a new webview message type; the command still exists.
- Variable highlighting inside body and table cells: only the URL is highlighted, but the meta line covers all of them.
- Inherit-auth-from-folder: not in the model.

## sidebar-tree.html -> tree.ts
Implemented:
- A method badge per request: SVG icons in `media/methods`, with dark and light variants. Labels are GET / POST / PUT / PAT / DEL, and other methods show "...".
- `resourceUri` is set on each request, so git M/U decorations come from VS Code's SCM support.
- contextValue, ids, commands and hover actions are unchanged; the environment quick pick and status bar item are unchanged.

Deferred:
- PATCH is shown as "PAT" because 5 characters do not fit in a 16px icon.
- No custom filter command; VS Code's built-in tree find still works.

## runner.html -> runnerPanel.ts, runnerView.ts, media/runner.css
Implemented:
- Scripts stay disabled; CSP is `default-src 'none'`; all text is escaped.
- A `<progress>` bar that is re-rendered on each result.
- Summary counts: passed, failed, done/total, time, cancelled.
- Rows with method badges; failed rows show "expected X, received Y" inline.

Deferred:
- Filter chips, expandable failure detail, rerun / export buttons: these need scripts.
- Assertion, size and average columns: there is no data for them.

## import-flow.html -> importReport.ts, importReportView.ts, media/import.css
Implemented:
- After the existing confirm prompt and the direct write, a report webview opens (scripts disabled).
- Counts table; collections; environments; files written; secrets moved to .env (names only); names that were already in .env; unreadable variables and where to put them; warnings and skipped items per source with reasons.

Deferred:
- Preview / dry-run step: decided against for now.
- Footer action buttons: need scripts.
- "Converted exactly vs scripts dropped" split and "renamed on clash" counts: the writer does not track these; dropped scripts appear as importer warnings.

## Security invariants
- CSP is unchanged in form: the editor uses `default-src 'none'` plus a script nonce; runner and import have no scripts.
- `grep innerHTML/insertAdjacentHTML/outerHTML` over media/ and src/ finds only a comment.
- The webview message allowlist is the previous set plus `vars`; it carries variable names only, validated against the name regex and capped at 500.
- The editor message handler now validates all incoming fields.
- Host confirmation gate, secret masking, network behavior: untouched.

## Checks (2026-12-14)
- `npx tsc --noEmit`: pass
- `npx eslint src test`: pass
- `npx vitest run`: 16 files, 180/180 pass. New test files: varTokens, runnerView, treeBadge, importReport.
- `npm run smoke`: SMOKE OK (16 commands registered / 16 contributed)
- `npm run package`: plainwire-0.1.0.vsix, 26 files, 64.79 KB (66,346 bytes)
- Isolated install: `code --extensions-dir <tmp> --user-data-dir <tmp> --install-extension` succeeded; `--list-extensions` shows shuraim.plainwire@0.1.0. The temp dirs were removed afterwards.
