# Theme-aware form controls: status (2026-12-18)

Bug: WebSocket load panel **Message template** rendered as a white box in a dark theme (screenshot 2026-12-18).

## Cause
`media/load.css` styled only `.field input` and `.field select`; the `<textarea id="ws-message">` had no rules, so Chromium drew its default white field. The webviews also had no `color-scheme`, so native widgets (checkboxes, spinners, scrollbars, select popups) used light defaults.

## Audit (every input/select/textarea in webviews)
| Panel | Control | Before | Now |
|---|---|---|---|
| Load (`media/load.js`) | WS Message template textarea | white | themed by `.field textarea` (input background/foreground/border, mono) |
| Load | number inputs, profile/metric selects | themed | unchanged, focus border added |
| Load | Expect echo / Compare checkboxes | light native | `color-scheme` + `accent-color` |
| Editor (`media/editor.js`) | `.t` inputs/selects/textareas, URL bar, method/proto selects | themed | unchanged |
| Editor | `.cell` key/value, form-data, captures, assertions inputs/selects | themed by table rules | backed by base default |
| Editor | pre-run path/condition/minutes/variable/value | unstyled (white) | base default |
| Editor | `script-area` textarea (only when Monaco bundle missing) | unstyled (white) | base default + mono sizing |
| Editor | body, scripts, messages, GraphQL, response viewer | Monaco | Monaco (unchanged) |
| Runner, Import report | no form fields | n/a | base default applies if added |

Fix in `media/base.css`: `color-scheme` per theme kind and a zero-specificity `:where(textarea, select, input:not(checkbox/radio/...))` default using `--vscode-input-*` variables, plus placeholder, disabled, focus, option and checkbox accent rules. Panel-specific rules still win.

## Monaco
Code/JSON editing in the request editor already uses Monaco. The load Message template stays a themed monospace textarea: it is a short template with `{{vars}}`, and the load form is fully re-rendered on each change, so a Monaco instance there would be torn down each render. Can be done as a follow-up if wanted.

## Tests
- New `test/theme-controls.test.ts` (5): color-scheme, base default uses theme variables, load textarea themed, every webview loads base.css, no hard-coded white backgrounds.
- `npx vitest run`: 92 files, 1204 passed. 7 unhandled Monaco `Canceled` rejections from `webview-clipboard.test.ts` are pre-existing.

## VSIX and isolated install
- `plainwire-0.1.0.vsix`, 40 files, 2.22 MB (`vsce package --no-dependencies`).
- `code --user-data-dir /tmp/pw-iso-0sAJ/ud --extensions-dir /tmp/pw-iso-0sAJ/ext --install-extension plainwire-0.1.0.vsix` → `shuraim.plainwire@0.1.0`. Installed `media/base.css` contains `color-scheme` and the themed default; `media/load.css` contains `.field textarea`.

## Retest
1. Dark theme, open a WebSocket request, **Load Test**: Message template is the same dark field as the numbers; focus shows the focus border; during a run it dims.
2. Switch to Light and High Contrast: fields follow the theme.
3. Request editor > Pre-run: add a step; path/condition/minutes fields are dark.
4. Checkboxes (Expect echo, Settings) render dark in dark themes.

Not pushed.
