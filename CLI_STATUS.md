# Plainwire CLI (Go) - Status (2026-12-14)

Location: `cli/` (module `github.com/shuraim/plainwire/cli`, Go 1.23+, **stdlib only, zero dependencies**). Nothing is published, pushed or uploaded.

## What was built

- `plainwire run [path]`: path defaults to `api/` in the cwd. A folder runs recursively; a single file runs alone. Use `plainwire --version` and `plainwire run --help`. The command layout leaves room for a later `plainwire import` (not built).
- Packages: `internal/model` (request format v1, `.env`, environments.json, `{{var}}`), `internal/discover` (tree order), `internal/build` (request building), `internal/httpx` (hardened sender), `internal/runner` (pass/fail, host pinning, redaction), `internal/report` (table, json, junit), `internal/app` (flags, exit codes).
- Discovery order is the same as the extension tree (`store.ts scanFolder`):
  - Entries starting with `.`, `node_modules`, `.git` and symlinks are skipped.
  - Valid JSON without `"kind":"request"` is ignored.
  - Invalid JSON and newer `version` files are included as failed items.
  - Within a folder, requests sort by `seq` ascending (no seq = last), then by name (case-insensitive). Then sub-folders follow, alphabetically and depth-first.
- Variable precedence (first match wins): `--var` > `--var-from-env NAME` > `.env.<env>` > `environments.json[env]` > `.env`.
  - The process environment is never read unless a variable is named with `--var-from-env`.
  - `--env` is optional. Without it, only `.env` applies.
  - `environments.json` is the nearest one from the run path up to `--root` (default cwd), or the one given with `--environments`.
- Unresolved variables fail the request without sending it. `--allow-unresolved` sends the request with the variables left literal, as the extension does, and notes this in the reason.
- HTTP:
  - Uses the stdlib client.
  - Redirects are followed manually, up to 10.
  - A cross-origin redirect keeps only Accept, Accept-Language, User-Agent, Content-Type and Cache-Control.
  - https to http is refused, and only http and https are allowed.
  - Response bodies are capped at 50 MB decoded, the `--timeout` default is 30s, and TLS verification is always on.
- Pass/fail and exit codes: a request passes on `expect.status`, or on any 2xx when that is not set. Exit codes are 0 for all pass, 1 for any fail, and 2 for usage or config errors.
- Host pinning: `--allow-host <origin>` can be repeated. Any other origin, including redirect targets and localhost, fails before anything is sent. With no `--allow-host`, any host is allowed and a note is printed to stderr. There is no prompt in CI.
- Masking:
  - Authorization (the scheme word such as `Bearer` stays visible), Proxy-Authorization, Cookie, Set-Cookie and secret-looking headers are hidden entirely.
  - Secret-looking query params and URL userinfo are masked.
  - All values from `.env` and `--var-from-env` are masked, in raw and every URL/form-encoded form. So are values of secret-looking names from `--var` and `environments.json`.
  - Other `--var` and environments values (for example `baseUrl`) stay visible so reports show the host. This is a judgement call; see the decisions section.
- No telemetry, no account, no network except the user's requests.

## Parity evidence vs extension

- `build` golden tests port every `buildRequest` case from `test/variables.test.ts` with exact expected strings, for example `https://h/items?x=1&q=a%20b` and the Basic token. They add params `?`/`&`/`#` handling, `encodeURIComponent` and `URLSearchParams` encoding for `!'()*~`, space and unicode, graphql with/without/invalid variables, and GET/HEAD dropping the body.
- Content-Type rules match the extension. The json/text/xml/graphql defaults are added only when no Content-Type header is set; this includes the extension quirk where GET/HEAD still get the header but no body. form-urlencoded and form-data get what `fetch()` sets (`application/x-www-form-urlencoded;charset=UTF-8` and a multipart boundary).
- Redirect logic is ported from `send.ts redirectHop` and tested against local httptest servers: 303 and POST 301/302 become GET, cross-origin header stripping is asserted from the second server's view, and https to http is refused.
- Known small differences (documented, not fixed):
  1. GraphQL `variables` objects are re-serialized with sorted keys (Go maps), where JS keeps insertion order. The JSON is the same in meaning.
  2. Names that differ only in case sort in byte order (`B` before `b`), where JS `localeCompare` may put lowercase first.
  3. An environment whose value is an array is dropped, where TS keeps it as an index map.
  4. The proxy comes from the standard `HTTP(S)_PROXY` env (Go default).

## Tests

`go vet ./...` and `gofmt -l .` are clean. `go test ./...` gives **57 passing tests, 0 failing, 0 skipped**:

| Package | Tests |
| --- | --- |
| model | 7 |
| discover | 4 |
| build | 11 |
| httpx | 13 (live local servers: redirects, >10 hops, timeout, 51 MB cap, gzip decoded size, CheckHost before contact, self-signed TLS rejected) |
| runner | 10 (incl. secret sweep over every Result field) |
| report | 6 (JSON/JUnit round trip, hostile names, no invented values) |
| app | 5 (precedence, `--var-from-env`, OS env not read, exit-2 cases, redaction policy) |
| e2e (`cli/e2e_test.go`) | 1 |

The e2e test builds the real binary and runs it against `testdata/e2e/api` and a local server. It checks order, that `--var` beats `.env.<env>` and `.env`, that a stray `API_TOKEN` in the OS env is ignored, exit 0/1/2, and that the JUnit file parses with 4 tests and 1 failure. It also checks that unresolved requests are not sent, that host pinning works both ways, and that the secret is absent from table/json/junit output.

One real bug was found by the tests and fixed: a secret containing `!` or a space leaked into the URL because the redactor did not register its `encodeURIComponent` form.

## Binaries (`cli/scripts/build-dist.sh 0.1.0`, `-trimpath -s -w`, CGO off)

| File | Size |
| --- | --- |
| plainwire_0.1.0_linux_amd64 | 7.2 MB (7,229,600) |
| plainwire_0.1.0_linux_arm64 | 6.7 MB (6,684,832) |
| plainwire_0.1.0_darwin_amd64 | 7.4 MB (7,399,456) |
| plainwire_0.1.0_darwin_arm64 | 6.8 MB (6,845,970) |
| plainwire_0.1.0_windows_amd64.exe | 7.4 MB (7,435,776) |

`cli/dist/SHA256SUMS` is generated and `dist/` is gitignored. The darwin and windows builds are cross-compiled and have **not been run** on those OSes. The macOS binaries are unsigned and not notarized.

## License gating design note (Shuraim's decision)

The CLI is **not gated** and stays free. If a Pro tier ever needs CLI features, offline verification would slot in without a server:

- The license is a small signed token (for example Ed25519 over `{email-hash, plan, features, expiry}`) issued by the Paddle webhook flow. It is pasted into `PLAINWIRE_LICENSE` or `~/.config/plainwire/license`.
- The CLI embeds only the public key and verifies the token locally with `crypto/ed25519` (stdlib). It never phones home, and an expired license degrades to the free features instead of failing CI.
- A check would live in `internal/app` as a feature gate before a Pro-only subcommand or flag. Request running, all reporters, host pinning and the security features never touch it.
- Suggested split: free forever covers `run`, all reporters, environments, CI use and import. Pro candidates are team or advanced features (OpenAPI sync or contract checks, data-driven iterations, parallel runs, HTML reports). This is Shuraim's call.

## Known gaps

- No `import` subcommand yet. Requests run sequentially; there is no request chaining, data files, or assertions beyond status.
- form-data has text fields only (same as the extension); file uploads are not supported.
- There is no response body output, even in verbose mode, which shows only size and content type. This is deliberate, to avoid printing secrets.
- `--var` values with ordinary names are shown in URLs (see Masking).
- The Windows and macOS binaries are untested on real machines.
- `go install ...@latest` works only once the repo is public.

## Next steps

1. Shuraim: confirm the masking policy for ordinary `--var` values and the free/Pro split.
2. Create the GitHub repo, then attach `cli/dist/*` and SHA256SUMS to a release (needs approval).
3. Smoke-test the darwin and windows binaries on real machines.
4. Possibly add `plainwire import` (Postman/Thunder/cURL to files), reusing the TS importer fixtures as golden cases.

## Swarm

Spawning worked. There were 3 parallel workers, each with its own files: reporters (`internal/report/*`), unit tests (`internal/*/*_test.go`), and docs/packaging (README section, CHANGELOG, `scripts/build-dist.sh`, `.gitignore`). I wrote the core packages, the app, the e2e test and this file. I also integrated the workers' output and fixed the redactor bug and the table alignment in verbose mode. I corrected the README masking text after changing the policy.

## VSIX

README and CHANGELOG changed, so I repackaged: `plainwire-0.1.0.vsix`, 11 files, 51.12 KB. No `cli/` files are included, because `.vscodeignore` excludes them. No extension code changed.
