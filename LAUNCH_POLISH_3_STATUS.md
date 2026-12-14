# Launch polish 3 - status

Scope: multipart file upload, code snippets, per-request settings, run 2 leftovers. Nothing pushed.

## Summary

| # | Item | Status | Commit |
| --- | --- | --- | --- |
| 4 | Leftovers: README settings table, CLI network error headlines | DONE | 1eb3f34 |
| 3 | Per-request settings (TLS verify, redirects, max redirects, timeout) | DONE (code + tests); GUI needs a manual check | 244e0ea |
| 1 | Multipart file upload + binary body, CLI parity, importers | DONE (code + tests); GUI needs a manual check | e198aca |
| 2 | Code snippets (cURL, fetch, Python requests, Go net/http) | DONE (code + tests); GUI needs a manual check | bf54274 |
| - | README / CHANGELOG / TODO / schema doc | DONE | 559f3fb |

Order: item 4 first (small), then 3, 1, 2, so the snippet generator could cover file fields and settings.

## Tests

| | Before | After |
| --- | --- | --- |
| TS (vitest) | 422 | 472, all passing (+11 request settings, +9 uploads, +27 snippets, +3 curl/importer additions) |
| Go (top-level tests) | 76 | 83, all passing (+NetworkErrorHeadlines, RequestSettings, ParseSettings, TLSOffWarningAndStrictTLS, MultipartUploadRoundTrip, UploadOutsideRootRefused, ParseFileFields) |

Also: `tsc --noEmit` clean, `eslint src test` clean (test/fixtures now ignored: golden `.mjs` snippets are not lint targets), `go vet` clean, `npm run smoke` -> `SMOKE OK` (19 commands registered = contributed).

Existing tests changed (not weakened; behaviour changed by design):
- `schema.test.ts`, `edge-cases.test.ts`, Go `model_test.go`: used `"binary"` as their example of an unknown body type. `binary` is now valid, so they use `"multipart-mixed"`.
- Importer tests (`postman`, `thunder`, `real-importers`, `realistic-import`) and `curl.test.ts`: asserted that file fields were warned and skipped. They now assert that the file fields are mapped with their paths, and that the warnings are reported. `real-importers` computes the expected mapped/no-path counts from each real source.

## 4. Leftovers (1eb3f34)

- README settings table: `plainwire.requestsFolder` (default `plainwire/`), `plainwire.folder` noted as deprecated.
- CLI `netReason` now starts with the same plain-language headlines as the extension: DNS, refused, timeout, reset/EOF, unreachable, TLS certificate, TLS record header (plain http). The Go error text follows as `Detail:`. Tested against a real refused port, a `.invalid` host and a self-signed `httptest` TLS server. Secrets are still redacted by the runner.

## 3. Per-request settings (244e0ea)

- Schema (additive): `settings: { verifySsl, followRedirects, maxRedirects 0..50, timeoutMs 1..3600000 }`. Only non-defaults are written; invalid values are a FormatError (TS and Go).
- Go model uses safe zero values (`SkipTLSVerify`, `NoRedirects`, `MaxRedirects *int`), so any `Request{}` built in code verifies TLS by default.
- TLS off in the extension: undici `Agent` with `rejectUnauthorized:false`, built from the class of Node's own global fetch dispatcher (no new dependency; bundling undici would have roughly tripled `extension.js`). If the runtime does not expose it, the send **fails closed** with a clear message. Only that one request uses it; the next request verifies again (tested).
- Never silent: a banner in the Settings tab, a clickable "TLS verification OFF" marker under the URL bar, a marker on the response bar, a warning on every runner row (even when it passed) plus a run banner. In the CLI: a WARNING line on stderr listing the requests, a table REASON prefix, `warning` in JSON and `system-err` in JUnit. `--strict-tls` forces verification.
- OAuth2 token requests always verify TLS (documented; TODO if needed).
- Host gate and redirect rules are unchanged; `maxRedirects`/`followRedirects` only limit them.
- Import: Postman `protocolProfileBehavior` (`strictSSL`, `followRedirects`, `maxRedirects`, with a loud warning for strictSSL false). cURL `-k` maps to `verifySsl:false` (it was previously only warned) and `-m/--max-time` to `timeoutMs`. cURL export adds `--insecure` / `--max-time`, but deliberately not `--location`: curl -L forwards custom headers such as API keys to other hosts on redirect.
- Real-server tests: self-signed HTTPS (openssl-generated cert) refused by default and accepted with `verifySsl:false`; redirect chains for max/follow; a slow endpoint for the timeout. The Go equivalents use `httptest`.

## 1. Multipart file upload (e198aca)

- Schema: `form[i].type: "file"` (form-data only) with `value` = path, optional `contentType`, `fileName`; `body.type: "binary"` + `body.file`.
- Paths are relative to the workspace root (where `.env` lives) or CLI `--root`, and `{{vars}}` are substituted. The picker (`showOpenDialog`) stores a workspace-relative path when it can; only the path goes back to the webview, never the contents.
- **Security decision:** a request file from a cloned repo could point at `~/.ssh/id_rsa`. Real paths (symlinks resolved) outside the root are refused unless explicitly allowed. The extension shows a modal confirm listing each outside path (single send and Run Collection); the CLI needs `--allow-files-outside-root`. Tested: absolute, `../`, symlink escape. Also tested: the server is never hit. Max 100 MB per file; GET/HEAD never read files.
- Unreadable or missing file: the request is not sent, with a reason that contains no contents.
- Masking: tests use a sentinel file content and assert it never appears in `ExecuteResult`, the runner summary, Go `Result` JSON or the serialized request file. CLI `--verbose` prints headers only.
- Real multipart round trip: the TS tests parse the received body with the platform `FormData` parser; the Go tests use `MultipartReader`. Both check field order, filename, guessed and explicit Content-Type, exact bytes, disabled fields, and the binary body with its default and override Content-Type.
- Importers: Postman `formdata` file fields (`src` string or array) and `mode: file`; Thunder `files[]` and `binary` body. These are mapped when a path exists, and reported because the path usually points at the author's machine. Fields without a path are skipped and reported. cURL `-F name=@file;type=..;filename=..` and `--data-binary @file` are imported; `-F x=<file` and `-d @file` are still warned.
- UI: the multipart table has a Text/File select per row, a "..." picker, a part Content-Type input and "+ Text field" / "+ File" buttons. The new "File" body mode has a path input and a "Choose file..." button.

## 2. Code snippets (bf54274)

- `src/snippets.ts`: one intermediate form, rendered per language. **Plainwire: Copy as Code Snippet** opens a quick pick of the languages. It is available from the editor **Code** button, the request context menu and the palette. It copies the snippet and offers "Open in Editor" (an untitled document with the right language).
- Secrets: no variable maps are ever passed, so `{{vars}}` stay literal; OAuth2 becomes `Bearer <OAUTH2_ACCESS_TOKEN>` with a note naming the token URL (the client secret never appears). Files are referenced by path. The session redactor runs over the output as a backstop. Basic auth is native per language (`btoa`, `auth=()`, `SetBasicAuth`), so `{{user}}` is not hidden inside base64.
- TLS off: every language gets a WARNING comment, plus `verify=False` / `InsecureSkipVerify` / `--insecure`.
- Tests: 20 golden files (5 requests x 4 languages) in `test/fixtures/snippets/`. Syntax is checked with `node --check`, Python `ast.parse`, `gofmt -l -e` and `sh -n`. Runnable requests (JSON + basic auth + query, multipart with a file, urlencoded, binary) are **executed** with node, python3 + requests 2.31, `go run` and curl against a local server. The test asserts identical method, path, headers, body bytes and multipart parts in every language.
- First test run deadlocked: `execFileSync` blocked the in-process server; switched to async exec.

## VSIX

`npm run package` -> `plainwire-0.1.0.vsix`, 27 files, 208.37 KB (was ~202 KB). Installed into an isolated profile (`code --user-data-dir /tmp/pw-iso/ud --extensions-dir /tmp/pw-iso/ext --install-extension`): "successfully installed", listed as `shuraim.plainwire@0.1.0`. The installed `package.json` contains `copyAsSnippet`, and `dist/extension.js` contains the new code. No `.map`, `src/` or `test/` in the package.

## Model split

Opus 5.5 coordinator did all the work solo. No subagents (0 Sonnet, 0 Haiku).

## Needs manual GUI check (not verified here, no display)

- Multipart table (Text/File select, picker, relative path stored), File body mode, the outside-workspace confirm modal.
- Settings tab network section, the TLS OFF banner and URL-bar marker, the response marker, the runner banner.
- Code button quick pick and Open in Editor.
- **TLS off inside the real VS Code extension host:** verified under Node 24 (vitest) only. VS Code may wrap the global fetch dispatcher (proxy support); then the send fails closed with "TLS verification could not be turned off in this runtime" rather than sending insecurely or silently verifying.

## Remaining / known gaps

- cURL export of basic auth still base64-encodes the literal `{{user}}:{{pass}}` (pre-existing; the other languages are native). In TODO.
- OAuth2 token endpoints always verify TLS; Thunder has no per-request settings to import; Postman has no per-request timeout field.
- Python snippet only notes `maxRedirects` (requests needs a Session to set it).
- Multipart filename escaping differs slightly between Node's FormData (percent-encodes quotes) and Go (backslash), for names that contain quotes.
- Older items from run 2 are still open (public-suffix list, GraphQL highlighting, manual GUI checks of runs 1-2).
