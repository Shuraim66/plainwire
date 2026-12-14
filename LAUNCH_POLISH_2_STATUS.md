# Launch polish 2 - status

Scope: repo URL fix, real body editor (GUI notes 17 + 19), cookie jar (GUI note 20). Run 1 work untouched. Nothing pushed.

## Summary

| # | Item | Status | Commit |
| --- | --- | --- | --- |
| 0 | Repo URL fix | DONE | 79dc84e |
| 1 | Body editor (CodeMirror 6) | DONE (code + tests); GUI needs a manual check | d781b38 |
| 2 | Cookie jar, extension | DONE (code + tests); quick pick UI needs a manual check | ee83da1 |
| 2b | Cookie jar, CLI parity (`--cookies`) | DONE | 3fdc1ca |
| - | README / CHANGELOG / TODO / this file | DONE | (docs commit) |

## Tests

| | Before | After |
| --- | --- | --- |
| TS (vitest) | 374 | 422 (+30 body format, +18 cookies), all passing |
| Go (top-level tests) | 73 | 76 (+3 cookie tests), all passing |

Also: `tsc --noEmit` clean, `eslint src test` clean, `go vet` clean, `npm run smoke` -> `SMOKE OK` (18 commands registered = contributed). The smoke script was already failing before this run (`cfg.inspect is not a function`, its mock lacked `inspect` used by run 1's folder setting); the mock now has it.

## 0. Repo URL fix (79dc84e)

- `package.json` `repository.url` -> `https://github.com/Shuraim66/plainwire.git`.
- README `go install github.com/Shuraim66/plainwire/cli/cmd/plainwire@latest`.
- Grep found the wrong-case owner also in the **Go module path** (`cli/go.mod` and every import, plus `cli/scripts/build-dist.sh` ldflags). Go module paths are case-sensitive and `go install` requires the module path to match the repo, so these were changed too; `go build` / `go test` pass.
- Left as-is (historical records, not shipped): `CLI_STATUS.md`, `QA_SECURITY_STATUS.md`, `LAUNCH_POLISH_1_STATUS.md` mention the old path.
- `publisher` in package.json is still `shuraim` (a Marketplace publisher id, not a GitHub owner; QA notes call it a placeholder). Decide when creating the publisher account.

## 1. Body editor (d781b38)

What changed:
- `src/webview/bodyEditor.ts` -> esbuild IIFE bundle `dist/bodyEditor.js` (always minified), loaded by the request editor webview with the same nonce as `media/editor.js`. Included in the VSIX via `.vscodeignore`.
- JSON and XML: syntax highlighting (VS Code theme colours via CSS variables), line numbers, active line, bracket matching, undo history, Tab indents. Text: line numbers, no language. GraphQL query: plain text (no cheap CM6 GraphQL mode; TODO). GraphQL variables: JSON mode + validation. Form / multipart: unchanged key-value tables.
- `{{variables}}` are highlighted inside the body editor (new; the old textarea had no variable highlighting, so nothing regressed. URL-bar highlighting/hover is untouched).
- Inline status line under the editor: `Invalid JSON at line 3, column 8: Unexpected ",", expected a value` or `Valid JSON`, updated on every keystroke, before Send. Unquoted `{{vars}}` count as valid (masked to a same-length number before checking). XML gets a tag-balance check. Invalid JSON is flagged, not blocked (deliberately broken bodies are a real testing need; the TODO lists an optional block setting).
- Format JSON (as before) and new Format XML.
- "Content-Type sent: application/json (from body type; add a Content-Type header to override)", or the user's own header value "(from your Headers tab, overrides the body type)". Switching mode re-renders with the new language, validator and Content-Type line.
- Preserved: untouched bodies are never written back (the editor only reports real document changes), so they round-trip byte-identical; the editor keeps the body's own line separator (CRLF bodies stay CRLF after edits). Every change updates `req.body.content` and calls the existing `scheduleSave()`, so autosave/dirty and Send (which posts `req`) use the current content. Ctrl/Cmd+Enter inside the editor sends (the editor swallows its default "insert blank line" and the global handler sends). If the bundle failed to load, the old textarea is used.

Testable logic in `src/model/bodyFormat.ts` (shared by the webview bundle and `src/http/build.ts`, so the displayed Content-Type is the one sent): `contentTypeFor`, `languageFor`, `validateJson` (own scanner with exact offsets; modern V8 `JSON.parse` messages no longer include a position), `formatJson`, `formatXml`, `validateXml`, `maskVars`. Tests in `test/bodyFormat.test.ts`, including a check that `buildRequest` sends exactly `contentTypeFor(mode)` and that `validateJson` agrees with `JSON.parse` on 18 edge cases.

### Editor choice: CodeMirror 6

- **Size:** `dist/bodyEditor.js` is 346,721 bytes minified (~114 KB gzip) for view, state, commands, language, lang-json, lang-xml. VSIX: **79,106 bytes before -> ~202 KB after** (197.6 KB as reported by vsce; uncompressed contents 206,823 -> 578,093 bytes). Monaco would add several MB (editor core + workers) and needs worker/blob setup in the webview.
- **Offline:** fully bundled by esbuild; the bundle contains no `fetch`, `XMLHttpRequest`, `importScripts` or remote URLs (only the SVG namespace string). No CDN.
- **CSP:** unchanged policy (`default-src 'none'; style-src <cspSource>; script-src 'nonce-...'`). CodeMirror injects its styles through constructable stylesheets (`adoptedStyleSheets`) and sets element styles through the CSSOM, neither of which `style-src` blocks; no `unsafe-inline` / `unsafe-eval` added. The bundle contains no `innerHTML`.
- Dependencies are devDependencies pinned to exact versions in package.json/package-lock (`@codemirror/state 6.7.6, view 6.44.3, commands 6.11.2, language 6.13.1, lang-json 6.0.2, lang-xml 6.1.0, @lezer/highlight 1.2.5`); they end up only in the bundle.

## 2. Cookie jar (ee83da1, CLI 3fdc1ca)

- `src/http/cookies.ts` (pure): `parseSetCookie`, `CookieJar` (store / matching / header / purge / list / put / remove / clear / JSON round-trip), `mergeCookieHeader`, `maskSetCookie`. Rules: host-only vs Domain cookies (Domain must contain a dot and domain-match; IPs and single-label hosts host-only), RFC path matching with default-path, Secure only stored from and sent to https, Max-Age over Expires, expired dropped and purged, `__Secure-`/`__Host-` enforced, 4 KB per cookie, 1000 per jar.
- `src/http/send.ts`: on **every hop** the jar header is computed for that hop's URL and merged; `Set-Cookie` from every hop (including the 302 of a login) is stored via `getSetCookie()`. Combined with the existing rule that cross-origin redirects drop the manual `Cookie` header, nothing cookie-related follows a redirect to another host. OAuth2 token requests do not use the jar.
- Precedence: manual `Cookie` header wins per name; other jar cookies appended (README "Cookies", tested).
- Wired into single Send and Run Collection for the active environment. `plainwire.cookies.enabled` (default true).
- UI: **Cookies** button in the request editor and **Plainwire: Manage Cookies**: quick pick of the active environment's cookies, values shown as `•••`, per-cookie eye (explicit reveal), pencil (edit value in a password input box), trash (delete); "Clear all cookies for this environment" with a modal confirm. HttpOnly cookies are sent and shown masked like the others.
- No values in logs/history/errors: `Set-Cookie` header values are masked (`sid=•••; Path=/; HttpOnly`) in `executeRequest` output, which feeds the response view, in-memory history and runner (tested: the serialized result does not contain the value). Assertions still evaluate on the raw response. The CLI already masks `Cookie`/`Set-Cookie` fully in `--verbose`.

### Storage choice: SecretStorage

One SecretStorage entry per workspace folder + environment (JSON array of cookies), loaded lazily, written debounced (300 ms) and flushed on deactivate.
- Why: cookies are bearer credentials. SecretStorage is the OS keychain (or VS Code's encrypted store) and never part of the workspace, so cookies cannot be committed, synced by Settings Sync, or read by another extension.
- Trade-off vs workspaceState: async access and a keychain dependency (on Linux without a keyring VS Code falls back to its own weaker store or may prompt); entries are not visible in any file for inspection, only through Manage Cookies. Unreadable entries start an empty jar and their content is never echoed.
- Session cookies (no expiry) persist until cleared, like Postman, so a login survives a reload. Documented in README.

### CLI parity

`plainwire run --cookies`: opt-in, in-memory jar for the run (Go stdlib `net/http/cookiejar`, no PSL), never written to disk. Same per-hop lookup and manual-wins merge (`httpx.MergeCookies`). Off by default so CI runs stay stateless. Differences documented in README: Go's jar does not enforce `__Secure-`/`__Host-` prefixes; no persistence across runs (TODO).

## Model split

Opus 5.5 coordinator did all work solo. No subagents (0 Sonnet, 0 Haiku).

## Needs manual GUI check (not verified here, no display)

- Body editor renders in a real webview with the CSP (CodeMirror styles applied, no CSP console errors), colours in light and dark themes, line numbers, validation line updates while typing, Format JSON/XML, Content-Type line, switching modes changes highlighting, Ctrl+Enter from inside the editor sends exactly once, autosave of edits.
- Cursor position in the body editor is lost when the request section re-renders after Send/response (same as the old textarea, which was also recreated).
- Cookies button and Manage Cookies quick pick: reveal / edit / delete / clear all; persistence across a VS Code restart (SecretStorage).
- Verified headlessly only: the bundle loads in a VM context and exports its API; the extension activates (smoke).

## Remaining / known gaps

- README Settings table still lists `plainwire.folder` with default `api` (run 1 renamed it to `plainwire.requestsFolder`, default `plainwire/`); not touched, as run 1 scope.
- TODO.md: public-suffix list, CLI jar persistence and prefix rules, GraphQL highlighting, optional block-on-invalid-JSON, manual GUI check.
