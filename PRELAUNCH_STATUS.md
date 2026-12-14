# Plainwire prelaunch status - 2026-12-14

Verdict: **PASS** for all three workstreams on automated evidence. **GUI NOT RUN**: there is no display on this machine (`DISPLAY` unset), so the webview editor, Tests tab and runner panel have not been exercised by hand.

## Commits (local only, not pushed)

| Commit | Content |
| --- | --- |
| `a0e2306`, `f829859` | Schema v1 additive (oauth2 client_credentials, expect assertions), parity goldens |
| `387ff6b` | WIP: oauth2 token module, assertion evaluator, redact helper |
| `ec19f6a` | Extension: OAuth2 send path, token cache, 401 retry, token host gate, assertions, Tests tab |
| `a3b1ead` | CLI: OAuth2 with per-run cache, 401 retry, host pinning; assertions in all reporters |
| `2286d91` | Importers + real fixtures (this finishing run), README, CHANGELOG |

## 1. Real-world fixtures

- 33 public sources in `test/fixtures/real/`: 11 Thunder export files, 7 Thunder data folders, 15 Postman v2.x collections (403 KB). All from MIT, MIT-0, Apache-2.0 or Unlicense GitHub repos, pinned to a commit. Source URL, commit, license and sanitization notes per file in `test/fixtures/real/README.md`.
- Sanitization checked independently in this run: a scan of every key/value pair whose name looks secret (password, secret, token, apiKey) found only empty values, `{{templates}}`, `REDACTED_*` placeholders or non-secret settings (`addTokenTo`, `tokenName`, `accessTokenUrl`...). No JWT, AWS, GitHub, Stripe or Slack key shapes. A test also asserts this (`fixtures are sanitized`).
- `test/real-importers.test.ts`: 140 tests. Per file: detected, request count matches the source (no silent skips), every Thunder test converted or reported, every lossy Postman feature reported against the right request, written files schema-valid with no literal secrets.
- Fixtures are not shipped in the VSIX (checked with `unzip -l`).

Bugs found by the real fixtures and fixed (each with a regression test):

1. Thunder exports with the newer `clientName` header were not recognized.
2. Thunder `settings.options.baseUrl` was ignored, so relative URLs imported broken.
3. Thunder `formencoded` body type (seen in real exports) was dropped.
4. Thunder empty script containers (`{inlineScripts: []}`) were warned about as scripts.
5. Thunder folder/collection tests were not inherited.
6. Postman `auth: {type: "inherit"}` was warned as an unsupported auth type instead of inheriting.
7. Postman v1 collections were "format not recognized"; now refused with "re-export as v2.1".
8. Postman saved example responses, folder-level scripts and empty items were silently dropped; now reported.
9. OAuth2 client credentials (Thunder and Postman) imported as "no auth"; now mapped, with the client secret moved to `.env` by the writer. Other grants warn precisely (including Postman's implicit `authorization_code` default).

Existing tests changed (reviewed, not weakened): `test/thunder.test.ts` and `test/realistic-import.test.ts` previously expected some Thunder tests to be dropped with a warning; they now assert the exact declarative assertions produced and the exact remaining warnings (warning count 8 -> 7 because one test is now converted).

Importer work from the interrupted worker was reviewed in full and kept: script conversion is pattern matching only (nothing evaluated), control flow makes a whole script unconvertible rather than partially converted.

## 2. OAuth2 (client credentials)

Extension (`test/oauth2.test.ts`, `test/host-trust.test.ts`, `test/security.test.ts`):
- token fetch, cache per settings, refresh with 30 s skew, one 401 retry and never two, no redirects followed from the token endpoint, unresolved variables send nothing;
- masking: response view, history, error messages, URL query, runner results and rendered runner view asserted free of the secret and token; nothing written to disk (saved file keeps `{{vars}}`); nothing logged to console;
- host gate: token origin listed alongside the request origin; a trusted API host does not trust the token host.

CLI (`cli/internal/oauth2`, `cli/e2e_oauth_test.go`, `cli/internal/report`):
- token host not in `--allow-host` -> exit 1 with zero token and API calls;
- `invalid_client` error output contains no secret; reporters (table/json/junit) asserted free of secret values.

Parity: `test/fixtures/parity/` goldens for token request building, loaded by both the vitest and Go suites.

## 3. Assertions

`expect.maxTimeMs` and `expect.assertions` (JSON path, header, body). Same golden cases evaluated by the extension runner and the Go CLI. Secret-looking fields masked in failure messages. Importers produce them from Thunder tests and simple Postman scripts.

## Checks (run in this session)

| Check | Result |
| --- | --- |
| `npm test` | 20 files, **368 passed**, 0 failed |
| `npm run typecheck` | clean |
| `npm run lint` | clean |
| `npm run smoke` | SMOKE OK, 17 commands registered / 17 contributed |
| `gofmt -l .` (cli) | no files |
| `go vet ./...` | clean |
| `go test -count=1 ./...` | 10 packages ok, 79 top-level tests, 0 failed |

## Artifacts

- `plainwire-0.1.0.vsix`: 26 files, 79,106 bytes (77.25 KB). Isolated install with a temp `--user-data-dir` and `--extensions-dir` succeeded (`shuraim.plainwire-0.1.0`).
- `cli/dist/` (gitignored), rebuilt with `cli/scripts/build-dist.sh`; `sha256sum -c SHA256SUMS` all OK; `linux_amd64 --version` prints `plainwire 0.1.0`.

| Binary | Bytes | SHA256 |
| --- | --- | --- |
| darwin_amd64 | 7,503,248 | `4c70136e082809501bfeb5dd474692a6a74f60e8345301cea8809a8147332c36` |
| darwin_arm64 | 6,929,922 | `0e0f92fedc003170f368bdfb8156c2037bd5553a58a633562044cc3e05306739` |
| linux_amd64 | 7,336,096 | `3cbaf3060e7908ae05e18f3db39378efd429e1b8bbae4bdaabaa54a56bf70ad0` |
| linux_arm64 | 6,815,904 | `c15d252c9539476f8593f6a3452cfc5bb6dda0851e8c88194fc9cee86d71771d` |
| windows_amd64.exe | 7,538,688 | `4c48585fdf4737ccb84cee92a03fac963d5852d291d969b28ccacde8ae82a941` |

## Model split used

- Earlier prelaunch runs: coordinator on Opus 5.5 with three parallel workers (real fixtures/importers, extension OAuth2 + assertions, Go CLI). The run log does not record which model each worker used, so it is not claimed here.
- This finishing run: Opus 5.5 coordinator only, no subagents. The remaining work was review, security verification and integration judgment (Opus-tier per the standing split), plus short mechanical steps (docs, packaging) that did not justify spawning a cold Sonnet/Haiku worker.

## Known gaps

- GUI NOT RUN (no display): editor, Tests tab, OAuth2 settings UI and runner panel unverified by hand; README screenshots still missing.
- macOS and Windows binaries are cross-compiled only, not executed.
- No test against a live third-party OAuth2 server; token flows are verified against local test servers.
- Still in TODO: import preview, OAuth2 authorization code flow (PKCE, post-launch), CLI load testing, file uploads, richer assertions.
- Not pushed. Commits contain no Claude attribution; older trailers to be stripped by Scout before push after Shuraim's approval.
