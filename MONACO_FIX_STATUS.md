# GUI pass fixes (Monaco body editor, real validation, auto headers): DONE, GUI not hand-tested

Date: 2026-12-15. Trigger: Shuraim's GUI pass with a real Postman Opensearch collection.

## Root cause of "textarea" and "Valid JSON"

The body editor was already a bundled CodeMirror 6 editor (`dist/bodyEditor.js`), but the request webview's `localResourceRoots` only listed `media/`. The webview refused to load anything from `dist/`, so `window.PlainwireBodyEditor` was undefined and `media/editor.js` fell back to a plain textarea. With no validator loaded, `problemFor()` returned "no problem" and the status line said **Valid JSON** / **Valid XML** for any text. That is how `{ date":"1,708,612,970.194", ...}` showed as valid. (The old JSON scanner did flag this sample when it ran. The old XML check was only a tag-balance regex and would have passed it.)

Fixes: `dist/` added to `localResourceRoots` (test in `test/editor-csp.test.ts`), and the status line now says "not checked: the body editor did not load" instead of Valid when the bundle is missing.

## Commits

| Item | Commit | Summary |
| --- | --- | --- |
| 1 Monaco | `1c13288` | Monaco replaces CodeMirror, plus the `localResourceRoots` fix and the new CSP |
| 2 Validation | `fb783e2` | JSON.parse decides JSON validity, a real XML well-formedness check, regression tests |
| 3 Auto headers | `2e4b410` | Auto-generated headers section, Plainwire User-Agent, wire-verified tests |
| Docs | (this commit) | MONACO_FIX_STATUS.md, TODO |

## 1. Monaco body editor

- `src/webview/bodyEditor.ts` (same API as before: `create`, `setText`, `setSchema`, `insertAtCursor`, `getText`, plus `format` and `problemsFor`). Used for JSON, XML and Text bodies, the GraphQL query and the GraphQL variables.
- Line numbers, folding, find, bracket matching, multi-cursor, context menu.
- Highlighting: our own small JSON Monarch tokenizer, Monaco's XML (vendored as `src/webview/xmlLang.ts`, MIT, see "Bundle choice") and GraphQL (`basic-languages/graphql`).
- Theme: a `plainwire` theme based on `vs` / `vs-dark` / `hc-black` / `hc-light`, picked from the webview `body` class. The editor background comes from `--vscode-input-background`. A MutationObserver re-applies it when VS Code switches theme.
- Diagnostics: there are **no** Monaco language workers. Plainwire's validators (`src/model/bodyFormat.ts`) run on every change and set Monaco markers (red squiggle, message on hover, F8 navigation). The status line under the editor calls the same function, so the two always agree.
- `{{variables}}`: decorations (`.pw-var`), so the language tokenizer is untouched. JSON also has a `variable` token.
- Format: the button, Shift+Alt+F, or the context menu "Format Body". It runs as one editor edit, so a single undo reverts it, and it saves through the normal change path. Malformed JSON/XML gets an error message and is left unchanged.
- Ctrl/Cmd+Enter inside the editor sends, replacing Monaco's "insert line after".
- Saving and dirty state: the model change calls `onChange`, which sets `req.body.content` and `scheduleSave()`, the same path the textarea and CodeMirror used. CRLF bodies keep CRLF (Monaco keeps the model's EOL).
- GraphQL: schema autocomplete through `graphql-language-service` (`getAutocompleteSuggestions`) and schema validation as markers (`gqlSchema.validateQuery`, which masks `{{vars}}`). The Explorer insert still works.
- Height: grows with the content from 160 px up to 60% of the viewport. `automaticLayout` is on.
- Editor worker: `dist/editorWorker.js` (Monaco's editor worker, used for word and link computations). The webview cannot start a worker from an extension resource URL, so the bundle fetches the file and starts it from a `blob:` URL. If that fails, Monaco runs the same code on the main thread.
- Removed: all `@codemirror/*`, `@lezer/highlight` and `cm6-graphql` dev dependencies. Added (dev, bundled, MIT): `monaco-editor` 0.55.1, `graphql-language-service` 6.0.2 (was already a transitive dependency), `fast-xml-parser` 5.12.1.

### CSP (src/ui/csp.ts, tested)

`default-src 'none'; style-src <cspSource> 'nonce-N'; style-src-attr 'unsafe-inline'; script-src 'nonce-N'; img-src <cspSource> data:; font-src data:; connect-src <cspSource>; worker-src blob:;`

- Scripts are still nonce-only, with no `unsafe-eval`.
- Monaco creates `<style>` elements at runtime. The bundle gives them the page nonce (it patches `document.createElement` for `style` before Monaco loads), so `style-src` does **not** need `unsafe-inline`.
- `style-src-attr 'unsafe-inline'` is new. Monaco's line renderer writes `style="..."` attributes, and headless Chrome reported 13 blocked inline style attributes without it. Style attributes cannot run script. This is the one loosening of the policy.
- `connect-src <cspSource>` and `worker-src blob:` are for the worker (the fetch of `dist/editorWorker.js`). `font-src data:` is for the codicon font, which is inlined in `bodyEditor.css`.

### Bundle choice and sizes

| Option | bodyEditor.js (minified) | Notes |
| --- | --- | --- |
| Before (CodeMirror 6 + cm6-graphql) | 624,297 | |
| `monaco-editor` `edcore.main` (all contribs) + basic-languages xml/graphql | 3,853,348 | + 304,998 CSS |
| **Chosen**: editor API + 19 needed contribs (`src/webview/monacoLite.ts`), XML Monarch vendored | **3,387,560** | + 285,647 CSS (codicon font inlined) + 283,730 worker |

- `monaco-editor-core` would not be smaller: it is the same editor code. The size is the core editor (`editor/common` + `editor/browser` + `base` is about 2.3 MB minified), not the languages.
- `basic-languages/xml/xml.js` side-effect imports every editor contribution, adding about 475 KB, so its 90-line Monarch definition is vendored. `graphql.js` has no such imports and is used directly.
- Left out: the JSON/CSS/HTML/TS language services and their workers, inline completions, sticky scroll, color picker, code lens, inlay hints, rename, go to symbol, quick access, the diff editor, and the GPU renderer.

| VSIX | Files | Bytes |
| --- | --- | --- |
| Before (FINAL_AUDIT_STATUS.md, rebuilt here as the baseline) | 35 | 682,724 |
| After item 1 | 37 | 1,547,027 |
| **After all three items** | **37** | **1,552,358 (1.48 MB)** |

Net +869,634 bytes compressed. `dist/extension.js` grew slightly (fast-xml-parser's validator is also used by the shared `bodyFormat.ts`).

## 2. Real validation

- `validateJson`: `JSON.parse(maskVars(text))` decides. The old scanner only supplies the message and position, and if it finds nothing, the position comes from JSON.parse's own message. It can no longer say valid for text JSON.parse rejects, or the opposite (an existing test runs 18 cases against JSON.parse, plus new ones). Unquoted `{{vars}}` are still allowed (masked to a same-length number).
- `validateXml`: fast-xml-parser `XMLValidator.validate` (tags, nesting, attribute syntax and duplicates, characters), plus Plainwire checks it does not make: exactly one root element, no text or CDATA outside the root, only the five predefined entities or character references unless there is a DOCTYPE, no bare `&`. Its unreadable "Invalid '[\"a\",\"b\"]' found" for unclosed tags becomes "<b> is never closed" at the right line.
- `formatXml` now refuses malformed XML, like `formatJson`.
- Status line: "Invalid JSON at line L, column C: message", the same text as the squiggle hover. It never says Valid without a parse.
- Regression tests (`test/bodyFormat.test.ts`) use the exact Opensearch sample: JSON mode gives line 1, column 3, "expected a quoted property name" (also checked on multi-line input), XML mode gives line 1, column 1, and Format refuses it in both modes. There are also 9 malformed-XML and 5 well-formed-XML cases.
- Checked in headless Chrome with the real webview page (same CSP shape, `media/editor.js`, the built bundle): the sample shows `Invalid JSON at line 1, column 3: ...` with 1 `.squiggly-error`, and in XML mode `Invalid XML at line 1, column 1: char '{' is not expected.` with 1 squiggle.

## 3. Auto-generated headers

`src/http/autoHeaders.ts` (pure) is computed in the extension host, because it needs the environment variables, the cookie jar and the session redactor. The webview gets the result over a new `autoHeaders` message. The Headers tab shows a collapsible, read-only "Auto-generated headers (N)" section under the editable table. It is collapsed by default, its open state is kept, and overridden rows are struck through with "Overridden by your header".

**Verified on the wire**, not assumed. A local HTTP server recorded raw request headers from Node's `fetch` under system Node 24.5.0 and under VS Code's own Electron Node 24.22.1 (`ELECTRON_RUN_AS_NODE`); both give the same set. A test (`autoHeaders matches the wire`) sends through `sendRequest` and checks that every listed header is on the wire with the listed value, and that nothing unlisted appears.

| Header | Value shown | Source |
| --- | --- | --- |
| Host | URL host (substituted, default port dropped) | fetch |
| User-Agent | `Plainwire/0.1.0` | **new**: `sendRequest` adds it when none is set |
| Accept | `*/*` | fetch |
| Accept-Encoding | `gzip, deflate` | fetch |
| Accept-Language | `*` | fetch |
| Sec-Fetch-Mode | `cors` | fetch |
| Connection | `keep-alive` | fetch |
| Content-Type | from the body type (`build.ts`); form bodies from fetch; multipart `boundary=<generated when the request is sent>` | build.ts / fetch |
| Content-Length | `<calculated when the request is sent>`, `0` for POST/PUT/PATCH without a body, omitted for GET/HEAD/DELETE/OPTIONS without a body | fetch |
| Authorization | masked: `Basic ••••••`, `Bearer ••••••` (custom prefix kept), `Digest ••••••` (note: sent only after the server's 401), OAuth2 `Bearer ••••••`, AWS `AWS4-HMAC-SHA256 Credential=••••••` | Auth tab |
| X-Amz-Date, X-Amz-Security-Token, X-Amz-Content-Sha256 | AWS SigV4 only (token only with a session token, content hash only for service `s3`, as `aws4` does) | sign.ts |
| Cookie | names with masked values, only when the jar has cookies for the URL | cookie jar |

Override rules, matching the code paths:

- A Headers-tab header with the same name (case-insensitive, enabled) overrides User-Agent, Accept, Accept-Encoding, Accept-Language, Sec-Fetch-Mode, Connection, Content-Type and Content-Length. Each name is listed once, never twice.
- Basic, Bearer and Digest: your Authorization wins (Digest then does no challenge round). OAuth2 and AWS SigV4 **replace** your Authorization (`withBearer` / `SIGNED_OUT` in the code). They are shown as active, with a note.
- Cookie: the jar merges into your Cookie header, and yours wins on a name clash.

Discrepancies found and noted (not "fixed" by inventing behaviour):

1. Node's fetch sent `User-Agent: node`. Plainwire set none. Now fixed: Plainwire sends `Plainwire/0.1.0` (a test ties it to package.json `version`).
2. An explicit **Host** header is silently dropped by Node's fetch, which always sends the URL host. The section says so on the Host row.
3. An explicit **Content-Length** is sent as-is. If it does not match the body, the send fails with "Request body length does not match content-length header". The row warns about this.
4. Node's fetch always adds `Accept-Language: *` and `Sec-Fetch-Mode: cors`. These are browser-isms, harmless for APIs, and are listed because they are really sent.
5. A GET/HEAD request with a JSON/XML/Text body type sends the Content-Type header but no body (existing `build.ts` behaviour). It is listed as sent, because it is.
6. The **Go CLI** is not changed. It sends Go's defaults (`User-Agent: Go-http-client/1.1`, `Accept-Encoding: gzip`), not this list. Added to TODO.
7. The list covers HTTP requests only. WebSocket, SSE, Socket.IO and gRPC have no auto section (TODO).

## Verification

| Check | Before | After |
| --- | --- | --- |
| Vitest | 41 files, 660 passed | **43 files, 698 passed** (+38: 4 CSP/resource-root, 19 validation, 15 auto headers) |
| tsc --noEmit | clean | clean |
| eslint src test | clean | clean |
| Smoke (activation) | - | 29/29 commands, SMOKE OK |
| Production build | ok | ok (`vscode:prepublish`) |
| VSIX | 35 files, 682,724 bytes | **37 files, 1,552,358 bytes** |
| Isolated install | - | `code --user-data-dir <tmp> --extensions-dir <tmp> --install-extension plainwire-0.1.0.vsix` OK; `--list-extensions` shows `shuraim.plainwire@0.1.0`; installed `dist/` has bodyEditor.js/.css, editorWorker.js, extension.js |
| Headless Chrome webview harness | - | Monaco mounts in JSON/XML/Text/GraphQL, no CSP violations after `style-src-attr`, dynamic `<style>` all nonce'd, worker started (no main-thread fallback warning), XML/JSON/GraphQL tokens correct, squiggle + status for the sample, `{{var}}` decorations, auto-headers section renders and requests data |

## Honest gaps

- **Not hand-tested in a real VS Code window** (no display here). The harness loads the real `media/editor.js` and bundle under the same CSP shape in headless Chrome, but it uses `'self'` instead of the `vscode-webview://` origin and a stubbed `acquireVsCodeApi`. Still to check by hand: the worker `fetch` from the real webview origin (it falls back to the main thread if blocked), the theme switch while open, focus and keyboard behaviour inside VS Code (Ctrl+Enter, Shift+Alt+F, Tab), copy/paste via the context menu, and how the editor looks next to real VS Code colours. The TODO has a manual GUI check item listing these.
- In headless Chrome the first paint after load sometimes shows text before tokens. The model tokens are correct, and a forced render shows the colours. I believe this is a headless animation-frame artifact, but it is unverified in VS Code.
- One harmless `ResizeObserver loop completed with undelivered notifications` error event was logged once during load (it comes from the auto-height plus `automaticLayout`). It is benign in Chromium, but it shows in the webview devtools console.
- The bundle is about 3.4 MB minified (VSIX +0.87 MB). That is the price of Monaco's core. CodeMirror was 0.6 MB.
- The Monaco find widget, hover and suggest widget use Monaco's own colours from the base theme, not every `--vscode-*` widget colour.
