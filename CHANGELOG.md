# Changelog

## 0.1.1 - 2026-12-18

- README: Install section links the Visual Studio Marketplace and Open VSX listings (replaces the "pending first publish" note).
- Version strings (User-Agent `Plainwire/0.1.1`, MCP server info) follow the package version.

## 0.1.0 - 2026-12-18

Initial release.

### Requests in your repo
- Requests are plain JSON files under `plainwire/` (setting `plainwire.requestsFolder`), one file per request; folders are collections. No account, no sign-in, no telemetry, works offline.
- Requests tree with create, rename, delete, drag to move (multi-select), protocol badges and automatic refresh on file changes. Open request tabs survive a window reload.
- Request editor: protocol selector (HTTP, GraphQL, WebSocket, SSE, Socket.IO, gRPC), method, URL, Params (query and path params), Headers (with the auto-generated headers listed), Body, Auth, Tests, Scripts, Pre-run, Docs (Markdown) and Settings tabs.
- Body types: JSON, text, XML, form URL-encoded, multipart form-data with files, binary file and GraphQL, edited in a bundled Monaco editor (works offline) with highlighting, real JSON/XML validation, `{{variable}}` highlighting and Format.
- Response panel: status, time, size, headers, Pretty view with folding, Find and Wrap, Raw, Copy, Save, and in-memory history. Responses are shown exactly as received.
- Per-request settings: Verify TLS (on by default), follow redirects, max redirects, timeout, proxy.

### Auth
- Basic, Bearer, OAuth2 (client credentials; authorization code with PKCE and a loopback redirect), AWS SigV4, Digest (SHA-256/MD5) and client certificates (mTLS, PEM or PFX). Tokens stay in memory; refresh tokens and cookies live in VS Code SecretStorage.

### Protocols
- HTTP with a cookie jar per environment, proxy support (HTTP, HTTPS, SOCKS5; `plainwire.proxy`, VS Code `http.proxy` or the usual environment variables).
- GraphQL: schema fetch by introspection or from a local SDL/introspection file, schema explorer, visual query builder, autocomplete and validation, and subscriptions over WebSocket (graphql-transport-ws).
- WebSocket (text/JSON messages, ping, binary frames as decoded text or hexdump), SSE, Socket.IO (emit and event timeline) and gRPC (unary, server-, client- and bidi-streaming; workspace `.proto` files or server reflection). All share a live timeline.

### Variables, environments, chaining
- Environments in `environments.json` with `{{variables}}`; secrets in `.env` / `.env.<environment>`. Environments view to create, rename and edit environments and variables, with a secret toggle that moves a value into a git-ignored `.env` file.
- Dynamic variables (`{{$uuid}}`, `{{$guid}}`, `{{$timestamp}}`, `{{$randomInt}}`, `{{$vu}}`, `{{$iteration}}`).
- Captures from JSON paths, headers or status for chaining requests; declarative assertions; pre-run requests with conditions.
- Unresolved variables block a send with a clear message and a quick way to add them.

### Scripts
- Pre- and post-request scripts with a `pw.*` API (a subset of Postman's `pm.*`) in a sandbox with a 1 s timeout and no file, network or process access. Script tests become checks; logs are shown and redacted. See docs/SCRIPTING.md.

### Running and testing
- Collection runner with data files (CSV or JSON), iterations, parallel iterations and standalone HTML reports.
- Load testing for HTTP and WebSocket requests: fixed, ramp, spike and peak profiles, live chart, p95 threshold, HTTP errors and failed checks counted apart, run history with reopen and compare. Loopback runs directly; other hosts are confirmed; hard caps apply.
- Activity view of every send, runner result, load run and stream connection, with filters.
- Local mock server (127.0.0.1 only) from request files or an OpenAPI file.

### Import and export
- Importers: Thunder Client, Postman (collections, environments and `pm.*` scripts), OpenAPI 3.0/3.1 and Swagger 2.0, cURL. Every import shows a preview first and moves secrets to `.env`.
- Sync with an OpenAPI file: three-way merge that keeps your edits and reports conflicts.
- Export to Postman, OpenAPI and `.http`; Copy as cURL; code snippets for cURL, JavaScript fetch, Python requests and Go.

### MCP server
- **Plainwire: Set up MCP** writes the config for Claude Code, Cursor, VS Code or Codex (`.codex/config.toml`, merged with existing settings). Tools to list, run and import requests, run collections, read environments, and open, send to, read and close WebSocket, SSE, Socket.IO and gRPC streams. Loopback only unless hosts are allowed in `.plainwire/mcp.json`; secrets and tokens are masked in every result.

### Go CLI
- `plainwire run` for CI (table, JSON, JUnit and HTML reporters; data files, iterations, parallel runs, cookies), `plainwire load` for load tests, and `plainwire mcp`, an MCP server on stdio. Prebuilt binaries for Linux, macOS and Windows.

### Security
- The first send to a new host asks first (trusted hosts per workspace; loopback trusted by default). Cross-origin redirects drop secret headers, https never downgrades to http, writes are confined to the requests folder, and secrets are masked in logs, reports, runner and CLI output and MCP results.
- Offline license key support (no account, no network calls). Every feature is free in this release.
