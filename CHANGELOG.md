# Changelog

## Unreleased

### plainwire CLI (Go)

- New free `plainwire run` command line runner in `cli/` for the same `api/` request files, in the extension's tree order. Build with `cd cli && go build -o plainwire ./cmd/plainwire`.
- Variable precedence `--var` > `--var-from-env` > `.env.<env>` > `environments.json[env]` > `.env`. The process environment is never read unless named. Unresolved variables fail the request unless `--allow-unresolved`.
- Pass on expected status or any 2xx. Exit codes 0 (all passed), 1 (any failed), 2 (usage or configuration error). Reporters `table`, `json`, `junit` with `--output`.
- Security: `--allow-host` pins origins (including redirect targets) before sending; a note is printed when none is given. Same hardened sender as the extension (manual redirects max 10, secret headers stripped cross-origin, no https to http, http/https only, 50 MB cap, TLS always verified, 30s default timeout). `--verbose` masks secrets.
- `cli/scripts/build-dist.sh` cross-compiles linux, macOS and Windows binaries with SHA256SUMS.

## 0.1.0 - unreleased

First build.

- Security: first send to a new host asks first (QA finding 5). Send, Run Collection and running all requests resolve the final URL, and a modal dialog asks before sending to an origin not yet trusted in this workspace (Allow once, Always allow, Cancel). Only variable names are shown, never values. Trusted hosts live in workspace storage, not in the repo. Localhost, 127.0.0.1 and [::1] are trusted by default. New command **Plainwire: Manage Trusted Hosts** and setting `plainwire.confirmNewHosts` (default on, user-level only).

- Renamed from "Local API Client" to Plainwire before first release (extension ID, command IDs, settings and views now use `plainwire`).

- Requests stored as plain JSON files under `api/` (format version 1), folders as collections.
- Tree view with create, rename, delete, and automatic refresh on file changes.
- Webview request editor: method, URL, query params, headers, body (JSON, text, XML, form URL-encoded, multipart form, GraphQL), auth (none, basic, bearer), Send.
- Response view: status, time, size, headers, pretty-printed and highlighted JSON. In-memory history only.
- Environments in `api/environments.json`, `{{var}}` substitution, `.env` and `.env.<environment>` support, active environment picker.
- Thunder Client importer: exports, legacy, v3 split-file and v4 folder-tree local storage layouts.
- Postman importer: collection v2.0/v2.1 and environment files.
- Secrets found during import are moved to `.env` files and replaced with `{{VARIABLES}}`.
- Sequential collection runner with pass/fail on status code.
- cURL import (parse only, secrets moved to `.env`) and Copy as cURL.
- Security: writes confined to the api folder (symlinks, `..`, absolute paths, reserved Windows names); manual redirects that drop secret headers across origins and refuse https to http; http/https only; 50 MB decoded response cap; `__proto__`/`constructor` keys ignored in environments.
- Importer fixes: empty Thunder path params become `{{var}}` placeholders, Thunder folder `containerId` cycles no longer drop requests, empty Postman collection scripts are not counted.
- No account, no telemetry, offline.
