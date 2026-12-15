# Final audit + launch prep: PASS (with open items for Shuraim)

Date: 2026-12-15. Scope: everything added since QA_SECURITY_STATUS.md (2026-12-14).

## Baseline vs after

| Check | Baseline (before changes) | After |
| --- | --- | --- |
| Vitest | 41 files, 658 passed | 41 files, **660 passed** (+2 regression tests) |
| tsc --noEmit | clean | clean |
| eslint src test | clean | clean |
| Smoke (activation) | not re-run at baseline (29/29 in post-launch 12) | 29/29 commands, SMOKE OK |
| Go vet | clean | clean |
| Go tests | 12 packages ok, 111 PASS, 0 FAIL | 12 packages ok, 111 PASS, 0 FAIL |
| Go tests with `-race` | **FAIL** (data race in cli/e2e_test.go; existed before, also on go1.27.4) | ok, all packages |
| govulncheck | 4 reachable stdlib vulns (go1.27.4) | No vulnerabilities found (go1.27.5) |
| npm audit --omit=dev | 0 | 0 |
| npm audit (dev) | 9 (7 moderate, 2 high) | unchanged (dev only, see below) |
| VSIX | 35 files, 680652 bytes | 35 files, 682724 bytes (666.7 KB) |

## Security findings

| # | Severity | Area | Finding | Status |
| --- | --- | --- | --- | --- |
| F1 | Low | Mock server | DNS rebinding: a web page whose domain re-resolves to 127.0.0.1 could read mock responses (no `Host` check). Mock bodies are user-authored fixtures, so the impact is limited | **Fixed**: non-loopback `Host` gets 421. Test in mock.test.ts (fails without the fix) |
| F2 | Low | Mock server | A response header with CR/LF or another invalid value (e.g. an OpenAPI example) made `writeHead` throw inside the extension host | **Fixed**: 500 JSON response instead. Same test |
| F3 | Low | gRPC proto files | A proto `import` not found inside the workspace fell back to the raw path, which protobufjs read relative to the extension host cwd (outside the workspace; parse errors could show a snippet to the local user) | **Fixed**: unresolved imports are skipped (bundled google/protobuf types still work). Test in grpc.test.ts (fails without the fix) |
| F4 | Medium (CLI dependency) | Go stdlib | GO-2026-7052, 7051, 7049, 7038 reachable from the CLI with go1.27.4 | **Fixed**: `toolchain go1.27.5` in cli/go.mod; govulncheck clean |
| F5 | n/a (test only) | CLI tests | Data race in e2e test (`sawAuth`) made `go test -race` fail | **Fixed** with a mutex-guarded value |
| O1 | Low | Importers | QA #8: importer variables named `__proto__` dropped | Open (carried over, data loss only) |
| O2 | Low | UI | QA #9: history/runner show substituted URL (secret in a query string visible on screen, memory only) | Open (carried over; known secrets are redacted by the session redactor) |
| O3 | Low | Importers | QA #10: secrets in URL query or body not scrubbed on import | Open (carried over, documented) |
| O4 | Low (dev only) | npm | 9 dev-dependency advisories (@azure/msal-node via vsce, css-what, glob, minimatch) | Open: not shipped (VSIX is an allowlist of 2 bundles + media) |

Checked and fine (no change needed):

- **Host gate** on every connection path: HTTP send, Run Collection (once up front, plus mid-run for captured hosts), WebSocket, SSE, Socket.IO and gRPC connect (shared `confirmHosts`), GraphQL schema fetch, gRPC reflection "Load methods" (proto-file mode needs no network), OAuth2 token endpoint and authorization-code sign-in URL. ws/wss and grpc/grpcs are separate origins. CLI: `--allow-host`; load test: loopback, `--allow-host` or typed `yes`, refused without a TTY, pinned to target origins.
- **Secret masking**: session redactor on WS/SSE/SIO/gRPC timelines and errors, runner rows, HTML report (data columns with secret-looking names added to the redactor), snippets; mock logs have no headers or bodies; OpenAPI sync keeps secrets in `.env` (tested).
- **CSP / HTML**: no `innerHTML`/`eval`/`new Function` in src; editor webview has CSP with nonce scripts; runner and import views have no scripts; HTML reports (TS and Go) have `default-src 'none'`, no scripts, and every value escaped (`& < > " '`); OAuth callback page `default-src 'none'`.
- **File confinement**: request/proto/import-path reads use realpath-inside-workspace checks; multipart/file bodies and certificate files outside the workspace need a modal confirm (CLI: refused unless `--allow-files-outside-root`); data and OpenAPI files are only those the user picks.
- **Mock server**: binds 127.0.0.1 only, CORS only for loopback origins, 1 MB body cap, no file serving or proxying.
- **Load caps**: 100 VUs, 10 min, 1000 req/s, 1,000,000 requests (constants in cli/internal/load/load.go, tested).
- **Licensing**: `LICENSE_PUBLIC_KEYS` is empty, verify-only in the extension, issuer not bundled (0 `Paddle-Signature` hits in the installed bundle), key in SecretStorage, no network. No private keys in the repo (only obvious fake test strings like `sk_live_abc123`).
- **OAuth2 PKCE**: refresh tokens in SecretStorage; loopback listener only; 256-bit `state` compared in constant time; verifier, code and tokens registered with the redactor; token requests never follow redirects and always verify TLS.
- **Redirects**: manual, max 10, cross-origin hops drop secret headers, https-to-http refused (HTTP and SSE share `redirectHop`); WebSocket does not follow redirects.
- **TLS defaults**: verification on unless a request sets `verifySsl: false` (loud warning everywhere; `--strict-tls` in CLI). mTLS is refused for stream requests rather than silently ignored. Node/Go default minimum TLS 1.2.

## Dependency and license inventory (shipped bundle)

Measured from an esbuild metafile of both bundles (minified bytes, before zip). All licenses are permissive. One compound license is noted.

| Package | Version | License | KB |
| --- | --- | --- | --- |
| @grpc/grpc-js | 1.14.7 | Apache-2.0 | 269.3 |
| (Plainwire source) | 0.1.0 | MIT | 258.3 |
| google-protobuf (via grpc-js-reflection-client) | 4.0.3 | BSD-3-Clause AND Apache-2.0 (note: compound, both permissive) | 236.8 |
| @codemirror/view | 6.44.3 | MIT | 186.4 |
| protobufjs | 8.8.1 | BSD-3-Clause | 139.6 |
| graphql | 16.15.0 | MIT | 132.3 |
| protobufjs (copy under @grpc/proto-loader) | 7.6.6 | BSD-3-Clause | 106.2 |
| lodash | 4.18.1 | MIT | 72.8 |
| @apidevtools/json-schema-ref-parser | 16.1.1 | MIT | 58.0 |
| ws | 8.23.2 | MIT | 48.7 |
| js-yaml | 5.6.0 | MIT | 46.9 |
| @codemirror/state | 6.7.6 | MIT | 46.1 |
| grpc-js-reflection-client | 1.4.3 | MIT | 44.5 |
| openapi-sampler | 1.7.12 | MIT | 42.9 |
| graphql-language-service, csv-parse, @codemirror/* (autocomplete, commands, language, lint, lang-xml, lang-json), @lezer/*, cm6-graphql, engine.io-client/parser, socket.io-client/parser, vscode-languageserver-types, aws4, xmlhttprequest-ssl, @js-sdsl/ordered-map, debug, ms, lodash.camelcase, style-mod, crelt, w3c-keyname, @marijn/find-cluster-break, supports-color, has-flag, @socket.io/component-emitter | various | MIT | 30.2 and smaller |
| long, @grpc/proto-loader | 5.3.2, 0.8.1 | Apache-2.0 | 10.8, 4.6 |
| @protobufjs/* (float, codegen, base64, utf8, fetch, eventemitter, path, aspromise, pool) | 1.x/2.x | BSD-3-Clause | 3.0 and smaller |

Totals: 57 entries: 42 MIT, 11 BSD-3-Clause, 3 Apache-2.0, 1 BSD-3-Clause AND Apache-2.0. No copyleft and no unknown licenses.

Go CLI modules: aws-sdk-go-v2 and smithy-go (Apache-2.0), icholy/digest (MIT), youmark/pkcs8 (MIT), golang.org/x/{term,time,crypto,sys} (BSD-3-Clause), go-pkcs12 (BSD-3-Clause). All permissive.

Bundle size notes: the gRPC stack (grpc-js + google-protobuf + two protobufjs copies) is about 750 KB of the ~1.9 MB of minified code. Deduping protobufjs v7 (already a TODO) and replacing google-protobuf would be the biggest wins.

VSIX contents: `.vscodeignore` is an allowlist. 35 files: package.json, README, CHANGELOG, LICENSE, dist/extension.js, dist/bodyEditor.js, media (css, editor.js, icons). No test fixtures, no `.map` files, 0 `sourceMappingURL`, 0 `/home/...` paths in the bundles, no `.env`.

## Listing readiness

| Item | State |
| --- | --- |
| displayName / description | Updated: "Plainwire - Git-Native API Client, No Login"; description lists protocols, imports and CLI (203 chars) |
| categories | Testing, Other (valid) |
| keywords | 20 (limit 30) |
| icon | media/icon.png 128x128 |
| galleryBanner | Added `#1e1e1e` dark. **Shuraim: confirm the colour against the icon** |
| homepage / bugs / repository | github.com/Shuraim66/plainwire (**repo not public yet**) |
| README top | Pitch, features, screenshot placeholders (HTML comment listing 5 shots), install, quickstart, privacy statement. Stale claims fixed ("TLS checks always on", "OAuth2 client credentials only", "only http/https", OpenAPI "one-time", Go 1.23) |
| CHANGELOG | 0.1.0 release draft summary at the top (date set at publish) |
| Migration guides | docs/MIGRATING_FROM_THUNDER.md, docs/MIGRATING_FROM_POSTMAN.md (linked from README) |
| Comparison | docs/COMPARISON.md, dated, sourced; unverified cells say "check source" and no competitor prices are quoted |
| **Needs Shuraim** | Screenshots (5 listed), publisher ID `shuraim` registered on VS Code Marketplace and Open VSX (placeholder until then), GitHub repo + push (README/package links point there), re-check comparison cells on release day, set the CHANGELOG date, manual GUI checks in TODO.md, Paddle/licensing items (unchanged) |

## Version recommendation: 0.1.0 (not bumped)

Ship as **0.1.0**. Reasons: no human has clicked through the GUI yet (many manual checks are still open in TODO.md), real-world importer data is still limited, the file format may still get additive changes, and several features are phase 1 (gRPC, Socket.IO, OpenAPI sync). A 0.x version tells users this honestly and keeps room to change things. Move to 1.0.0 once the manual GUI checks pass, the first users' imports work, and the file format is declared stable. The version was not changed.

## Commits

1. Mock server: non-loopback Host refused, invalid configured headers give 500 (+test)
2. gRPC proto imports confined to the workspace (+test)
3. Go toolchain go1.27.5 pin + e2e race fix
4. Listing: package.json, README top, CHANGELOG draft
5. Migration guides + README stale lines
6. Comparison doc
7. This status + TODO

## Model split

The coordinator (Opus 5.5) did everything, including the security audit, fixes and docs. No subagents (Sonnet/Haiku) were used and there was no swarm. Competitor facts came from web searches run directly.

## Gaps

- GUI still not exercised by a human (no display used).
- Competitor columns are partly unverified ("check source") on purpose.
- `npm audit` dev-only advisories remain (vsce chain).
- The isolated install was checked at /tmp/pw-iso17 (shuraim.plainwire@0.1.0; the installed bundle has the mock Host fix, 0 issuer strings). Extension behaviour inside a real window was not exercised.
