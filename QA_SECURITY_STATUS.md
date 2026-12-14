# Plainwire - QA and Security Status (2026-12-14)

## Rename verification

`grep -rniE 'local-api-client|Local API Client|localApiClient'` across the repo (excluding node_modules, dist, .git, logs, VSIX, prompt files and the historical BUILD_STATUS.md) returns exactly one hit:

```
CHANGELOG.md:7:- Renamed from "Local API Client" to Plainwire before first release ...
```

package.json: name `plainwire`, displayName "Plainwire - Git-Native REST Client, No Login", publisher `shuraim` (placeholder), repository `github.com/shuraim/plainwire`, categories Testing + Other (both valid), keywords rest, api, http, client, git, collections, postman import, thunder import, no login, offline. Old `local-api-client-0.1.0.vsix` deleted.

## Swarm usage

The earlier run (cut off by the usage limit) handled the rename, the first security fixes (commit f76e938), README/CHANGELOG work and the cURL/edge-case/realistic-fixture tests. In this run 3 subagents worked in parallel, each writing to its own files:

| Agent | Workstream | Files |
| --- | --- | --- |
| A | Fix 3 importer bugs found by QA (tests were `it.fails`) | src/importers/* |
| B | Wire cURL import/export into the extension | src/extension.ts, src/curl.ts, package.json, test/curl.test.ts |
| C | Read-only security audit (webviews, HTTP, JSON, secrets, activation, deps, bundle) | none (report only) |

I reviewed the audit, made the security fixes myself (src/http/send.ts, src/model/environments.ts, src/importers/writer.ts, test/send-security.test.ts), then integrated everything and re-ran all checks.

## Security findings

| # | Severity | Finding | Status |
| --- | --- | --- | --- |
| 1 | High (prev run) | Path traversal/symlink escape on write: `..`, absolute paths, null bytes, Windows separators, reserved names, symlinks out of api/ | Fixed in f76e938, tests in security.test.ts |
| 2 | High (prev run) | Unparseable environments.json could be overwritten on import; dotenv values not quoted; `plainwire.folder` / `.env.<env>` lookup not confined | Fixed in f76e938 |
| 3 | Medium | Response read fully into memory, decompression bomb (203 KB gzip expands to 200 MB) | **Fixed**: streamed read, 50 MB decoded cap, truncated flag. Test with a live gzip server |
| 4 | Medium | Redirect to another origin kept custom secret headers (X-Api-Key); https to http downgrade followed | **Fixed**: manual redirects (max 10). Cross-origin hops keep only safe headers; downgrade refused; 301/302 POST and 303 become GET. Tests with live servers |
| 5 | Medium (design) | A hostile request file in a shared repo can reference any `{{VAR}}` from `.env` and send it to an attacker host when the user clicks Send or Run Folder | **Fixed**: first-send host confirmation (see Finding 5 follow-up below) |
| 6 | Low | `__proto__` / `constructor` environment or variable names changed object semantics (no global pollution) | **Fixed** in environments.ts (skipped, `Object.hasOwn`); writer.ts uses `Object.hasOwn`. Test added |
| 7 | Low | Non-http schemes passed to fetch (file: failed anyway) | **Fixed**: only http/https. Test added |
| 8 | Low | Importer variables named `__proto__` silently dropped; `.env` key `__proto__` ignored | Open (data loss only, not exploitable) |
| 9 | Low | History list and runner table show the URL after substitution, so a secret in a query string is visible on screen (memory only, never on disk) | Open: mask secret-looking values |
| 10 | Low | cURL import and the other importers do not scrub secrets in the URL query or the body | Open, documented in README |
| 11 | Low (dev only) | `npm audit`: 9 issues (2 high) in @vscode/vsce dev dependencies. `npm audit --omit=dev`: 0 | Open: shipped bundle unaffected |

Checked and fine: webview CSP `default-src 'none'` with nonce scripts; no innerHTML (createElement/textContent only); runner panel has scripts disabled and escapes everything; webview messages are a fixed set, and save only writes the panel's own file; CRLF in header values is rejected by fetch; no `rejectUnauthorized: false`; single-pass variable substitution (no loops); output channel shows counts and names only, never secret values; activation only registers the tree, watcher and commands (nothing is sent or run); no scripting feature. The VSIX contains no source map and no `sourceMappingURL`.

## QA results

- `npm test`: **11 files, 151 tests passed, 0 failed, 0 expected-fail.** Covers unicode/emoji, long and duplicate names, empty collections, malformed files, missing vars, a 500-request tree, concurrent edits, realistic Thunder v4 and Postman fixtures, cURL, security.
- The 3 bugs QA found (previously `it.fails`) are fixed and the tests are now normal assertions: empty Thunder path param becomes `{{var}}`; Thunder folder `containerId` cycle no longer loses requests (folder placed at root with a warning); empty Postman collection scripts are not counted.
- `npm run typecheck`: clean. `npm run lint`: clean. `npm run smoke`: 15/15 contributed commands registered.
- Realistic import fixtures in `test/fixtures/realistic/` were built from the format notes in docs/THUNDER_FORMAT.md. They are **synthetic: real user data is still untested.**

## Headless GUI test: NOT RUN

Evidence: `which xvfb-run Xvfb` finds nothing, `$DISPLAY` is empty, and the session type is `tty`. There is a `/tmp/.X11-unix/X1` socket, but it is Shuraim's live desktop, so I deliberately did not open VS Code windows on it. No sudo was available to install Xvfb. Webview rendering, focus and clicks are **not verified**.

## cURL import/export: DONE

- `Plainwire: Import from cURL` (from the clipboard or pasted text; parse only, never executed; secrets moved to `.env`; writes are confined to the api folder; never overwrites a file).
- `Copy as cURL` (tree context menu and command palette; `{{vars}}` left unresolved, so no secrets reach the clipboard).
- Unit tests cover parsing, export and scrubbing. Not clicked through in a GUI (see above).

## VSIX

`plainwire-0.1.0.vsix`, 47,827 bytes (46.7 KB), 11 files (package.json, readme, changelog, LICENSE, media/{icon.png, editor.js, editor.css, activity.svg}, dist/extension.js). Installed into an isolated profile (`code --user-data-dir <tmp> --extensions-dir <tmp> --install-extension`), and `--list-extensions` showed `shuraim.plainwire@0.1.0`. The temp profile was then removed.

## Remaining risks

- No GUI pass: webview behaviour and keybindings have not been checked by hand.
- Importers have only been tested on synthetic fixtures, not real Thunder Client or Postman data.
- Finding 5 (a shared request file can send `.env` values to any host) needs a UX decision.
- `dist/` on disk is the dev build after `npm run smoke`. Always package via `npm run package` (prepublish rebuilds for production).

## Next steps needing Shuraim

1. **GUI pass and screenshots** (about 15 min): `code --install-extension plainwire-0.1.0.vsix`, try send, environments, cURL import and copy, Thunder and Postman import, Run Folder. Save `media/screenshot-editor.png` and `media/screenshot-runner.png` and reference them in the README.
2. **Real import data**: a sanitized real Thunder Client v4 folder and a real Postman export to add as fixtures.
3. **Publisher accounts**: VS Code Marketplace publisher (Microsoft account + Azure DevOps PAT, Marketplace Manage scope) and an Open VSX namespace (Eclipse agreement + token). Then set the real `publisher` in package.json.
4. **GitHub repo + push approval**: create `plainwire` repo, update `repository` URL, approve the first push (nothing pushed in this run).
5. **Paddle**: apply for a seller account for the future Pro tier. The free core and file storage stay free.
6. Decide on finding 5 (confirmation before sending to a new host).

## Finding 5 follow-up (2026-12-14): first-send host confirmation - Fixed

Approved by Shuraim. Done in one session, with no swarm (a small change, and PC load was high).

- **How:** before any send (editor Send, Run Collection, all requests) the final URL is built with the same variable maps used for the send, and its origin (scheme + host + port) is checked against the trusted hosts in VS Code `workspaceState` (`plainwire.trustedHosts`, never in a repo file). For untrusted origins there is one modal per action: origin(s), request names, env variable NAMES only. Buttons: Allow once / Always allow this host (these hosts) / Cancel (the VS Code modal built-in, which is also the default on Esc). A run collects all distinct untrusted origins upfront (shows 5, then "and N more") and sends nothing until confirmed.
- Logic: `src/security/hostTrust.ts` (pure). Glue: `src/ui/hostGate.ts`. Wired in `src/ui/editorPanel.ts` and `plainwire.runFolder` in `src/extension.ts`.
- `localhost`, `127.0.0.1`, `[::1]` trusted by default on any port (kept as specified, justified in README; `localhost.evil.com` and `127.0.0.2` are NOT trusted). I agree with this default.
- New command `Plainwire: Manage Trusted Hosts` (multi-select remove, Clear all, built-ins listed and not removable). New setting `plainwire.confirmNewHosts` (default true). **Deviation to flag:** I set it to `scope: application` (user-level only), because otherwise a hostile repo's `.vscode/settings.json` could disable the protection.
- Redirects: no mid-flight prompt. Cross-origin redirects already strip secret headers (finding 4). Noted in README.
- Invalid URL after substitution: no prompt (the send rejects it, so nothing leaves the machine).
- **Evidence:** `test/host-trust.test.ts`, 12 tests: trusted/untrusted, port and scheme mismatch, suffix-spoof hosts, localhost variants, invalid URL, substitution-resolved origin, Run Folder dedupe, var names from URL/headers/auth, and a check that the prompt text never contains the secret value (single and multi-host). `npm test`: 12 files, 163 passed, 0 failed. Typecheck and lint clean. Smoke: 16/16 commands registered. `npm run package`: plainwire-0.1.0.vsix, 48.99 KB (50,170 bytes), installed into an isolated extensions dir as `shuraim.plainwire@0.1.0`.
- Not verified: the modal in a real VS Code GUI (needs the manual GUI pass).
