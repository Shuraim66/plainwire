# Plainwire - Git-Native API Client, No Login

**The git-native, no-login, offline API client for VS Code.** REST, GraphQL, WebSocket, SSE, Socket.IO and gRPC, with requests stored as plain JSON files in your repo.

No account. No sign-in. No telemetry. Works fully offline. Free core, forever - file storage will never be paywalled.

![Plainwire request editor: a POST request with a JSON body on the left, the 201 Created JSON response on the right, and the Requests and Environments views in the sidebar](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/01-editor-response.png)

*Request editor and response view. Requests are plain JSON files under `plainwire/`; environments and secrets sit in the sidebar.*

## Plainwire - API client for VS Code, Cursor and VSCodium

REST, GraphQL, gRPC, WebSocket, SSE and Socket.IO in one native editor
extension - with load testing, a mock server, pre/post-request scripting, a
CLI for CI, and an MCP server for AI agents. No account. No sign-in. No
telemetry. Your requests are plain JSON files in your repo, so they diff in
pull requests and version alongside your code.

Works in VS Code (Marketplace) and in Cursor, VSCodium and other Open VSX
editors. Free and MIT-licensed.

## Protocols

| Protocol | Support |
|---|---|
| REST | Every method, params, headers, JSON/form/multipart/raw/file bodies, cookie jar |
| GraphQL | Schema explorer, visual query builder, autocomplete, subscriptions |
| gRPC | Unary, server-streaming, client-streaming and bidirectional streaming, reflection and .proto files, mTLS, health checks, Copy as grpcurl |
| WebSocket | Message timeline, binary JSON decode, reconnect |
| Server-Sent Events (SSE) | Live event stream |
| Socket.IO | Connect, emit and listen with a message timeline |

## Features

| Feature | Plainwire |
|---|---|
| Account required | No. No sign-in, no cloud sync, works fully offline |
| Storage | One plain JSON file per request under `plainwire/` in your repo - diffable, reviewable in PRs |
| Editors | VS Code, Cursor, VSCodium and other Open VSX editors |
| Scripting | Pre/post-request JavaScript (`pw.*`, converts Postman `pm.*`) plus declarative assertions on status, headers and JSON fields - free, not paywalled |
| Load testing | Fixed, ramp, spike and peak profiles for HTTP and WebSocket, live chart of virtual users, req/s, p95 latency and errors |
| Mock server | Serve your request files or an OpenAPI file on 127.0.0.1 |
| MCP server | Built in. One button writes the MCP config for Claude Code, Cursor, VS Code or Codex - agents list and run your saved requests with secret masking and host gating |
| CLI for CI | Go CLI (`plainwire run`) runs the same files in CI with table, JSON, JUnit or HTML output and exit codes; `plainwire mcp` serves MCP from the terminal |
| Collection runner | Run a folder with CSV/JSON data files, iterations, parallel runs, HTML report |
| Import | Thunder Client, Postman, Insomnia, Bruno, HAR, OpenAPI/Swagger, cURL - secrets extracted to `.env`, never written into request files |
| Export | Postman, OpenAPI, .http |
| Auth | Bearer, Basic, API key, OAuth2 (client credentials and PKCE), SigV4, digest, mTLS, NTLM |
| Environments | Per-server environments, `{{variables}}`, capture values from one response into the next request |
| Safety | First-send host confirmation, so a cloned repo cannot silently send your token to a new host |
| UI | Native VS Code UI - Monaco body/response editors with folding and validation, protocol selector, response panel, Activity view |

## Pricing

Free. MIT-licensed. No account, no telemetry.

## Links

- VS Code Marketplace: https://marketplace.visualstudio.com/items?itemName=shuraim.plainwire
- Open VSX (Cursor, VSCodium): https://open-vsx.org/extension/shuraim/plainwire
- Source: https://github.com/Shuraim66/plainwire

## Features

- **Files, not a database.** One readable JSON file per request under `plainwire/` (configurable); folders are collections. Diff them, review them in pull requests, commit them next to the code they test.
- **Full request editor**: params, headers, body (JSON, text, XML, form, multipart with files, binary file, GraphQL), and a response view with collapsible JSON/XML blocks (fold arrows, Fold all / Unfold all), Find, line wrap toggle, Pretty/Raw, Copy, Save to file and Copy headers.
- **Auth**: basic, bearer (API keys go in a header), OAuth2 (client credentials, authorization code + PKCE with a loopback redirect), AWS SigV4, Digest, NTLM (NTLMv2), inherited folder auth, and client certificates (mTLS, also for gRPC).
- **Environments** with `{{variables}}`; secrets live in `.env` files that stay out of git.
- **Protocols**: HTTP, GraphQL (schema explorer and visual query builder, autocomplete, subscriptions; the schema is fetched automatically for trusted hosts), WebSocket, Server-Sent Events, Socket.IO, gRPC (unary, server, client and bidirectional streaming, proto files or reflection, mTLS, compression, health check, Copy as grpcurl).
- **Scriptless GUI testing**: a visible **Tests** tab in every request with add/remove rows and dropdowns - status code equals, response time under, header exists/equals, body JSON path exists/equals/contains, body text contains. No JavaScript. Rows are saved in the request's JSON file (git-diffable) and run on send, in the collection runner, the CLI and MCP, with pass/fail per row in the response panel.
- **Tests and chaining**: status, header and JSONPath assertions; capture values from one response into the next request; pre-run requests (for example a login) with conditions.
- **Scripts**: pre- and post-request JavaScript (`pw.*`, a subset of Postman's `pm.*`) in a sandbox; results show in the response panel under Tests and Script logs.
- **Collection runner**: run a folder, with data files (CSV/JSON), iterations, parallel runs and a standalone HTML report.
- **Load testing** in the editor (**Load Test** button) for HTTP and WebSocket requests: fixed, ramp, spike and peak profiles, live chart with VUs, req/s, latency and errors, p95 threshold, saved result history with side-by-side compare. Loopback runs directly; other hosts need confirmation.
- **CLI for CI**: `plainwire run` (table, JSON, JUnit, HTML output), `plainwire load` for small load tests and `plainwire mcp`, same files as the extension.
- **Import** Thunder Client, Postman (collections and environments), Insomnia (v4 JSON, v5 YAML), Bruno, HAR, OpenAPI 3 and Swagger 2.0 (with later re-sync), and cURL; secrets found are moved to `.env`.
- **Export** a folder as Postman v2.1, OpenAPI 3.0 (JSON or YAML) or `.http`. Copy any request as cURL, fetch, Python requests or Go, and gRPC calls as grpcurl.
- **Folder settings**: headers and auth inherited from `_folder.json`, in the extension and the CLI.
- **Mock server** on 127.0.0.1 from your request files or an OpenAPI file.
- **MCP server for AI agents** (Claude Code, Cursor, VS Code, Codex): the **Set up MCP** button on the Requests view toolbar writes the config. Agents can list and run requests, and open WebSocket, SSE, Socket.IO and gRPC streams (send, read, close), with a host allow-list and secret masking.
- **Proxy**: HTTP, HTTPS and SOCKS5 proxies, VS Code `http.proxy` and `HTTPS_PROXY` / `NO_PROXY`; credentials in SecretStorage. Shown in each request's **Settings** tab.
- **Cookies, docs and history**: per-environment cookie jar, Markdown docs per request (Docs tab), in-memory response history and an Activity view of recent sends.
- **Safety by default**: a hostile request file in a shared repo cannot quietly send your secrets to a new host - the first send to any new host asks first.

## Screenshots

**GraphQL** - visual query builder driven by the fetched schema, with autocomplete in the query editor.

![GraphQL request with the schema-driven query builder ticking fields under the query, and the JSON result on the right](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/02-graphql-builder.png)

**Load testing** - ramp-up profile with a live chart of VUs, req/s, p95 latency and errors, per-request stats and saved run history.

![Load test of an HTTP request: profile settings, summary tiles, a chart of VUs, requests per second and 95th percentile latency over 40 seconds, and a history table of earlier runs](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/03-load-chart.png)

**WebSocket** - live message timeline with JSON pretty-printing, a hexdump view per frame, filtering and Copy all.

![Connected WebSocket request receiving a stream of JSON events, one frame shown as a hexdump](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/04-websocket-stream.png)

**gRPC** - bidirectional streaming with Send, End stream and Cancel; messages written as proto3 JSON.

![gRPC bidirectional streaming call to a Chat method, showing a sent message and the echoed reply in the timeline](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/05-grpc-bidi.png)

**MCP setup** - one button writes the MCP config for Claude Code, Cursor, VS Code or Codex.

![Set up MCP picker listing Claude Code (.mcp.json), Cursor (.cursor/mcp.json), VS Code (.vscode/mcp.json) and Codex (.codex/config.toml)](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/06-mcp-setup.png)

## Install

- VS Code: Extensions view, search for **Plainwire**, Install. Or install from the [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=shuraim.plainwire) or [Open VSX](https://open-vsx.org/extension/shuraim/plainwire) (VSCodium, Cursor and other Open VSX editors).
- From a file: `code --install-extension plainwire-<version>.vsix`.
- CLI: see [Command line runner (CLI)](#command-line-runner-cli).

## Privacy

No telemetry, no analytics, no account, no license server, no cloud sync. Plainwire makes no network calls except the requests you send. Your requests, environments and history stay in local files and VS Code storage on your machine (details under [Privacy](#privacy-details)).

## Getting started (quickstart)

1. Open a folder in VS Code.
2. Click the **Plainwire** icon in the activity bar.
3. Click **New Request** (or `Ctrl+Alt+N` / `Cmd+Alt+N`), pick the type (HTTP, GraphQL, WebSocket, SSE, Socket.IO or gRPC) and a name. A file like `plainwire/get-users.json` is created and opened. Shortcut: a name prefix sets the method or type (`POST Create user`, `WS Chat`, `SSE Feed`). The type can be changed later with the protocol selector at the top-left of the editor; the method dropdown next to it is shown for HTTP and GraphQL.
4. Enter a URL and press **Send** (`Ctrl+Enter` inside the editor, or `Ctrl+Alt+Enter` / `Cmd+Alt+Enter`).

Tip: type `POST Create user` as the request name to pre-select the method.

## Commands and keybindings

| Command | Keybinding |
| --- | --- |
| Plainwire: Send Request | `Ctrl+Alt+Enter` (`Cmd+Alt+Enter` on macOS) |
| Plainwire: New Request | `Ctrl+Alt+N` (`Cmd+Alt+N`) |
| Plainwire: Import... | `Ctrl+Alt+I` (`Cmd+Alt+I`) |
| Plainwire: Switch Environment | `Ctrl+Alt+E` (`Cmd+Alt+E`) |
| Plainwire: Run Collection | - |
| Plainwire: Import from Thunder Client | - |
| Plainwire: Import Postman Collection / Environment | - |
| Plainwire: Edit Environments File | - |
| Plainwire: Import from cURL | - |
| Plainwire: Load Test... (editor **Load Test** button, request/folder context menu) | - |
| Plainwire: Set up MCP (AI agents) (plug button on the Requests view toolbar) | - |
| Plainwire: Start Mock Server... / Stop Mock Server | - |
| Plainwire: Export Collection (Postman / OpenAPI / .http)... | - |
| Plainwire: Proxy Settings... / Set Proxy Credentials (also in the request **Settings** tab) | - |
| Copy as cURL (request context menu) | - |
| Copy as Code Snippet: cURL, JavaScript fetch, Python requests, Go net/http (request context menu, editor **Code** button) | - |

Right-click items in the tree to rename, delete, add folders, or run a folder.

**Drag and drop to move.** Drag one or more requests or folders onto a folder in the Requests view to move the files there (drop on a request to move into its folder, or on empty space for the top level). A folder cannot be dropped into itself or one of its subfolders. If the target already has an item with the same name, Plainwire asks before replacing it (the replaced item goes to the trash when possible) or lets you skip the clashes. Open request tabs follow the move, and folder settings (`_folder.json` headers and auth) from the new location apply on the next send. Everything else (load test, mock server, export, run report, captured variables, cookies, OAuth2 tokens, trusted hosts, proxy, license status) is in the **...** menu of the Requests view, so nothing needs the Command Palette.

## File format (version 1)

Everything lives under the folder set by `plainwire.requestsFolder` (default `plainwire/`, user or workspace setting).

```
plainwire/
  environments.json          <- environments (no secrets)
  users/                     <- a collection (any folder)
    get-user.json            <- one request per file
    create-user.json
    admin/                   <- sub-folders nest
      delete-user.json
.env                         <- secrets, shared by all environments (gitignored)
.env.dev                     <- secrets for the "dev" environment (gitignored)
```

### Request file

```json
{
  "kind": "request",
  "version": 1,
  "name": "Create user",
  "method": "POST",
  "url": "{{baseUrl}}/users",
  "seq": 20,
  "params": [
    { "name": "notify", "value": "true" },
    { "name": "debug", "value": "1", "enabled": false }
  ],
  "headers": [
    { "name": "Accept", "value": "application/json" }
  ],
  "body": {
    "type": "json",
    "content": "{\n  \"name\": \"Ada\"\n}"
  },
  "auth": { "type": "bearer", "token": "{{API_TOKEN}}" },
  "expect": { "status": 201 },
  "docs": "Creates a user."
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `kind` | yes | Always `"request"`. JSON files without it are ignored, so other JSON in the requests folder is safe. |
| `version` | yes | Format version, currently `1`. Newer versions are refused rather than misread. |
| `name` | yes | Display name. The file name is a slug of it. |
| `method` | yes | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`. |
| `url` | yes | May contain `{{variables}}`. Query params go in `params`. |
| `seq` | no | Sort order inside the folder (lower first). Ties sort by name. |
| `params`, `headers` | yes | Lists of `{ name, value, enabled? }`. `enabled` defaults to `true`. |
| `body.type` | yes | `none`, `json`, `text`, `xml`, `form-urlencoded`, `form-data`, `graphql`. |
| `body.content` | no | Raw text for json/text/xml; the query for graphql. |
| `body.variables` | no | GraphQL variables as JSON text. |
| `body.form` | no | Fields for the two form types. |
| `auth` | yes | `{ "type": "none" }`, `{ "type": "basic", "username", "password" }`, `{ "type": "bearer", "token", "prefix"? }`, or `oauth2` (see below). |
| `expect.status` | no | Used by the collection runner. Without it, any 2xx passes. |
| `expect.maxTimeMs` | no | Fails the request when the response takes longer (ms). |
| `expect.assertions` | no | Declarative checks on JSON fields, headers and body (see below). No scripts. |
| `docs` | no | Notes. |

Files are written with 2-space indentation, a trailing newline and a fixed key order, so diffs stay small.

The `oauth2` auth type and the `expect.maxTimeMs` / `expect.assertions` fields were added before launch without
changing the format version (still `1`; the change is additive). Builds that predate them refuse such files with a
clear error instead of sending them unauthenticated. Full contract: [docs/SCHEMA_PRELAUNCH.md](docs/SCHEMA_PRELAUNCH.md).

### OAuth2 (client credentials)

```json
"auth": {
  "type": "oauth2",
  "grant": "client_credentials",
  "tokenUrl": "https://auth.example.com/oauth/token",
  "clientId": "{{CLIENT_ID}}",
  "clientSecret": "{{CLIENT_SECRET}}",
  "scope": "read write",
  "audience": "https://api.example.com",
  "clientAuth": "basic",
  "extraParams": [{ "name": "resource", "value": "x" }]
}
```

- Plainwire POSTs `grant_type=client_credentials` to `tokenUrl` and sends `Authorization: Bearer <access_token>`.
  `clientAuth` is `basic` (HTTP Basic header) or `body` (`client_id` / `client_secret` form fields).
- Keep the secret in `.env` and reference it as `{{CLIENT_SECRET}}`. Importers move literal secrets there.
- Tokens are kept in memory only: per VS Code session in the extension (**Plainwire: Clear OAuth2 Tokens** drops
  them), per run in the CLI. They are never written to disk or logs and are masked in all output. An expired token
  (from `expires_in`) is refetched; a 401 response refetches the token and retries once.
- The token endpoint's host goes through the same first-send host confirmation (extension) and `--allow-host`
  pinning (CLI) as the request. Redirects from the token endpoint are not followed.
- Already have a token? Paste it into `.env` (for example `ACCESS_TOKEN=...`) and use bearer auth with
  `{{ACCESS_TOKEN}}`.
- Password and implicit grants are not supported (both are discouraged by OAuth 2.0 Security BCP).

### OAuth2 (authorization code + PKCE)

```json
"auth": {
  "type": "oauth2",
  "grant": "authorization_code",
  "authUrl": "https://auth.example.com/authorize",
  "tokenUrl": "https://auth.example.com/oauth/token",
  "clientId": "{{CLIENT_ID}}",
  "clientSecret": "",
  "scope": "openid profile read",
  "redirectUri": "http://127.0.0.1:8765/callback",
  "clientAuth": "basic"
}
```

- When you send without a valid token, your browser opens the sign-in page. Plainwire listens on `127.0.0.1` for the redirect for up to 5 minutes, checks `state`, and exchanges the code (with the PKCE verifier) at `tokenUrl`.
- **PKCE (S256)** is on by default (`"pkce": false` turns it off). The client secret is optional: with an empty secret, Plainwire acts as a public client and sends `client_id` in the body.
- **Redirect URI:** leave it out to use a random free port (`http://127.0.0.1:<port>/callback`, allowed for loopback by RFC 8252). Set it when your provider needs an exact registered URI. Only `http://127.0.0.1`, `localhost` or `[::1]` with a port is accepted.
- **Tokens:** the access token stays in memory for the VS Code session. A refresh token, if the server returns one, is stored in VS Code **SecretStorage** (OS keychain), never in files. It is used before asking you to sign in again. **Plainwire: Clear OAuth2 Tokens** removes both.
- The sign-in host and the token host are confirmed like any new host. The callback page is static and never shows request data.
- **CLI:** it cannot open a browser, so requests with this grant fail with a clear reason and are never sent. In CI, use client credentials, or put a token in an environment variable and use bearer auth with `{{ACCESS_TOKEN}}`.
- Extra parameters are added to the authorization URL (for example `prompt=consent` or `access_type=offline`). Details: [docs/OAUTH2_AUTHCODE.md](docs/OAUTH2_AUTHCODE.md).

### AWS Signature v4, Digest and client certificates

```json
"auth": { "type": "awsv4", "accessKeyId": "{{AWS_ACCESS_KEY_ID}}", "secretAccessKey": "{{AWS_SECRET_ACCESS_KEY}}", "region": "us-east-1", "service": "execute-api" }
"auth": { "type": "digest", "username": "ada", "password": "{{DIGEST_PASSWORD}}" }
"settings": { "clientCert": { "cert": "certs/client.crt", "key": "certs/client.key", "ca": "certs/ca.crt" } }
```

- **SigV4** signs the final method, URL, headers and body bytes on send (optional `sessionToken`). Plainwire never reads `~/.aws` or any credential chain.
- **Digest** answers one 401 Digest challenge (SHA-256 or MD5, `qop=auth`) and retries once. The password is never sent.
- **NTLM** (NTLMv2 only) runs the negotiate and authenticate handshake on one dedicated connection. Username can be `DOMAIN\\user`, or fill in Domain. The password should be a `{{VAR}}` from `.env`. The Go CLI does not support NTLM yet: it reports the request and sends nothing.
- **Client certificates** (mutual TLS): PEM `cert` + `key` or a `pfx`, an optional `passphrase` (use a `{{var}}`) and an optional extra `ca` added to the system roots, so verification stays on. Paths work like file uploads (inside the workspace, or confirmed).
- All three work in the editor, Run Collection and the CLI. Streaming requests refuse them with a clear message. Details: [docs/AUTH_SIGV4_DIGEST_MTLS.md](docs/AUTH_SIGV4_DIGEST_MTLS.md).

### Assertions

```json
"expect": {
  "status": 200,
  "maxTimeMs": 800,
  "assertions": [
    { "source": "json", "path": "$.data[0].id", "op": "equals", "value": 42 },
    { "source": "json", "path": "$.items", "op": "type", "value": "array" },
    { "source": "header", "name": "content-type", "op": "contains", "value": "json" },
    { "source": "body", "op": "contains", "value": "ok" }
  ]
}
```

| source | key | ops |
| --- | --- | --- |
| `json` | `path`: `$`, `.key`, `[0]`, `["odd key"]` (no wildcards) | `equals`, `notEquals`, `contains`, `exists`, `notExists`, `type` |
| `header` | `name` (case-insensitive) | `equals`, `contains`, `exists`, `notExists` |
| `body` | - | `contains`, `notContains` |

String values may use `{{variables}}`. The extension runner and the CLI evaluate assertions with the same shared
golden tests. Failures show expected vs received; values of secret-looking fields and headers (token, secret,
password, api key, cookie, authorization, session) are shown as `<masked>`. Edit them in the editor's
**Tests** tab (scriptless rows with dropdowns, next to the expected status and max time). Assertions never run code.

### gRPC

Pick **gRPC** in the method picker and use `grpc://host:port` (plaintext) or `grpcs://host:port` (TLS). In the **gRPC** tab, set the service and method, or press **Load methods** to list them from your `.proto` files or from the server (reflection). Write the request message as JSON in the **Message** tab and press **Invoke**.

- **Unary, server-streaming, client-streaming and bidirectional calls.** Responses, response metadata, the final status (code, details) and trailers appear in the live timeline. For client and bidi streaming, Invoke sends the first message. **Send** sends more messages and **End stream** half-closes the request stream.
- **Schema:** workspace `.proto` files (with imports and well-known types) or server reflection (v1, falling back to v1alpha).
- **Headers are metadata.** Auth (basic, bearer, OAuth2 client credentials) is sent as `authorization` metadata. The Settings timeout is the deadline, and Verify TLS can be turned off (loudly warned).
- **Validation:** fields that the message type does not have, and invalid enum names, are shown as warnings before the call.
- **Same safety as HTTP:** host confirmation (`grpcs://host` is its own origin), unresolved-variable check, and secret masking for errors and sent messages (incoming messages are shown as received in your panel).
- The CLI and Run Collection report gRPC requests as **SKIPPED** and never connect.

Built on `@grpc/grpc-js`, `protobufjs` and `grpc-js-reflection-client`. File format and details: [docs/GRPC.md](docs/GRPC.md).

### Socket.IO

Pick **Socket.IO** in the method picker and use `http(s)://host[:port]/namespace` (or `ws(s)://`). Set the event name in the **Emit** tab, write a text or JSON payload and press **Emit** once connected. Every event the server sends appears in the timeline with its name.

- WebSocket transport only, no automatic reconnect. The Engine.IO path (default `/socket.io`) is in Settings.
- Headers and auth go on the handshake. Host confirmation, the unresolved-variable check, TLS verification (on by default) and secret masking work as for WebSocket.
- The CLI and Run Collection report Socket.IO requests as **SKIPPED** and never connect.

Built on `socket.io-client`. File format and details: [docs/SOCKETIO.md](docs/SOCKETIO.md).

### Variable chaining (capture)

Capture a value from a response into a variable for later requests: a login token, a created id, a header. In the **Tests** tab, under **Capture into variables**, add a variable name, a source (`json` path, `header` or `status`) and, optionally, mark it **Secret**. In the file:

```json
"capture": [
  { "var": "authToken", "source": "json", "path": "$.access_token" },
  { "var": "orderId", "source": "json", "path": "$.data.id" }
]
```

Later requests use `{{authToken}}` and `{{orderId}}` like any variable. Captured values:

- are kept in **memory only**: per environment for the VS Code session, or per run in the CLI. They are never written to a file. **Plainwire: Captured Variables** lists them (masked) and clears them.
- take precedence over environment and `.env` values with the same name.
- are masked everywhere when secret. A value is secret when marked, or when the variable, JSON key or header name looks secret (`token`, `secret`, `password`, `session`, `cookie`, `authorization`...).
- show up as checks in the response Tests view, Run Collection and CLI reports. A capture that finds nothing fails the request, and dependent requests are then blocked as unresolved.

When a captured value changes a later request's host, Run Collection asks for confirmation before sending to that host. The CLI applies `--allow-host` to every resolved URL. Full rules: [docs/CAPTURE.md](docs/CAPTURE.md).

### Environments

`plainwire/environments.json`:

```json
{
  "kind": "environments",
  "version": 1,
  "environments": {
    "dev":  { "baseUrl": "http://localhost:3000" },
    "prod": { "baseUrl": "https://api.example.com" }
  }
}
```

The active environment is chosen with **Switch Environment** (status bar or `Ctrl+Alt+E`). It is stored in VS Code's workspace state, not in a file, so switching never creates a git diff.

`{{name}}` is resolved in the URL, params, headers, body and auth fields, in this order:

1. `.env.<active environment>` at the workspace root
2. `environments.json` -> active environment
3. `.env` at the workspace root

Unresolved variables are left as-is and listed under the URL. Each one is a link that opens **Add Variable** (Ctrl/Cmd+click on it in the URL does the same), and the "unresolved variables" prompt on Send has an **Add Variable...** button. The list refreshes when `.env`, `.env.<name>` or `environments.json` changes and after every send.

**Environments view** (Plainwire sidebar, under Requests): every environment with the active one marked (click the check to activate), its variables with where each comes from (`environments.json`, `.env.<env>`, shared `.env`; overridden ones are marked), and buttons to create, rename (pencil, right-click, or F2) or delete an environment and add, edit, move or delete a variable. Renaming keeps the environment's place and variables in `environments.json`; if it was active it stays active under the new name, and you are offered to rename `.env.<old>` to `.env.<new>` (an existing target file is never overwritten). When you add a variable you pick where it goes: **Plain value** (`environments.json`, committed) or **Secret** (`.env.<env>` or the shared `.env`, git-ignored; you are offered to add `.env*` to `.gitignore` if it is not there). Secret values are never shown in the tree. Details: [docs/VARIABLES.md](docs/VARIABLES.md).

**Path params:** `{{names}}` in the URL path (for example `{{baseUrl}}/users/{{id}}` from an OpenAPI import) appear in the Params tab under **Path params**. A value typed there is saved in that request file (`"pathParams"`) and used only in its URL; leave it empty to use the environment or `.env` instead (do that for secrets). The CLI resolves them the same way.

**Secrets belong in `.env` files, never in the requests folder.** Add `.env*` to your `.gitignore`.

### Body editor

The Body tab is a real code editor (CodeMirror 6, bundled in the extension, no CDN or network fetch): syntax highlighting and line numbers for JSON and XML, `{{variables}}` highlighted, and the Content-Type that will be sent shown above it (from the body type, or from your own `Content-Type` header, which always wins). Invalid JSON is flagged inline with line and column before you send (unquoted `{{variables}}` are allowed; they are substituted first), and XML is checked for unbalanced tags. **Format JSON** / **Format XML** pretty-print the body. GraphQL variables are highlighted and validated as JSON. GraphQL queries get syntax highlighting, and after **Fetch schema** (an introspection query with the request's own headers, auth and host confirmation; cached in memory for the session) autocomplete, inline validation against the schema and a schema **Explorer** (click a field to insert it, click a type to browse). Details: [docs/GRAPHQL.md](docs/GRAPHQL.md). Invalid JSON is flagged but not blocked: some APIs are tested with deliberately broken bodies.

### File uploads

Multipart bodies can mix text and file fields; the **File** body type sends one file as the whole body. The Multipart tab is a table like Postman's form-data: **Key**, **Type** (Text or File), **Value** (the full file path, also in the tooltip, with a **Choose...** button), **Content-Type** per file part (empty means auto: detected from the file extension; text parts are sent without one) and **Description** (a note saved in the request file, never sent).

```json
"body": {
  "type": "form-data",
  "form": [
    { "name": "title", "value": "Profile" },
    { "name": "avatar", "value": "fixtures/avatar.png", "type": "file" },
    { "name": "doc", "value": "docs/report.pdf", "type": "file", "contentType": "application/pdf", "fileName": "q3.pdf" }
  ]
}
"body": { "type": "binary", "file": "fixtures/blob.bin" }
```

- Paths are relative to the workspace folder (where `.env` lives) and may use `{{variables}}`. The picker stores a workspace-relative path when the file is inside the workspace.
- Files are read only when sending. Their contents are never written to the request file, history, runner output, logs or snippets.
- A file outside the workspace folder (absolute path, `../`, or a symlink pointing out) needs a modal confirmation listing the path on every send or run, so a request file from a shared repository cannot quietly upload something like `~/.ssh/id_rsa`. The CLI refuses such files unless `--allow-files-outside-root` is given.
- Part Content-Type defaults to a guess from the extension (fallback `application/octet-stream`); a binary body is sent as `application/octet-stream` unless you set a Content-Type header. Max 100 MB per file.
- Importers: Postman/Thunder file fields and binary bodies are imported with their original path (reported, as it usually points at another machine). Fields without a path are skipped and reported. cURL `-F name=@file` and `--data-binary @file` map too.

### Per-request settings

Settings tab, "Network (this request only)". Stored under `settings` only when different from the default:

```json
"settings": { "verifySsl": false, "followRedirects": false, "maxRedirects": 3, "timeoutMs": 5000 }
```

| Key | Default | |
| --- | --- | --- |
| `verifySsl` | `true` | `false` turns TLS certificate verification off for this request only. Never silent: a banner in the Settings tab, a "TLS verification OFF" marker under the URL bar and on the response, a warning on the runner row and a run banner, and a CLI warning on stderr plus in table/JUnit output. Use `plainwire run --strict-tls` in CI to force verification on regardless. OAuth2 token requests always verify. |
| `followRedirects` | `true` | `false` returns the 3xx response as-is. |
| `maxRedirects` | `10` | 0 to 50. |
| `timeoutMs` | `plainwire.timeoutMs` / `--timeout` | 1 to 3600000. |
| `clientCert` | none | Client certificate for mutual TLS: `cert` + `key` or `pfx`, optional `passphrase` and `ca`. See above. |

Host confirmation, `--allow-host` pinning and redirect safety (no https to http, credentials dropped on cross-origin hops) apply whatever these settings are. Imported from Postman `protocolProfileBehavior` (`strictSSL`, `followRedirects`, `maxRedirects`) and cURL `-k` / `--max-time`; cURL export adds `--insecure` / `--max-time`.

### Code snippets

**Copy as Code Snippet** (editor **Code** button, request context menu, command palette) produces cURL, JavaScript `fetch`, Python `requests` or Go `net/http`, then offers to open it in an editor tab.

- `{{variables}}` are left as written; nothing is resolved from `.env` or environments, so secrets stay out. Values typed literally into the request file appear as typed.
- OAuth2 becomes `Bearer <OAUTH2_ACCESS_TOKEN>` with a note naming the token URL.
- File uploads are referenced by path (`openAsBlob`, `open(..., "rb")`, `os.ReadFile`, `curl -F name=@"path"`) and read only when the snippet runs.
- Requests with TLS verification off get a WARNING comment (and `verify=False` / `InsecureSkipVerify` / `--insecure`).
- Exported cURL never adds `--location`: curl would forward custom headers such as API keys to another host on redirect, which Plainwire itself never does.

### Cookies

Plainwire keeps a cookie jar per environment, like a browser:

- `Set-Cookie` from every response (including redirect responses) is stored, and matching cookies are sent on later requests and in Run Collection. Domain, path, `Secure` (https only), `Max-Age` / `Expires` (expired cookies are dropped) and the `__Secure-` / `__Host-` prefixes are honoured. There is no public-suffix list: a `Domain` attribute must contain a dot and match the host.
- **Precedence:** a `Cookie` header you set in the Headers tab wins per cookie name. Jar cookies with other names are appended after it, and jar cookies with the same name are not sent.
- **Redirects:** cookies are looked up for each hop's own URL, so a redirect to another host never receives the first host's cookies (manual `Cookie` headers are dropped on cross-origin redirects, like `Authorization`).
- **Storage:** cookies are secrets. They are stored in VS Code **SecretStorage** (the OS keychain or VS Code's encrypted store), per workspace and environment, never in request, environment or any other workspace file, so they cannot be committed. Session cookies (no expiry) are kept until you clear them.
- **View / edit / clear:** the **Cookies** button in the request editor or **Plainwire: Manage Cookies** lists the active environment's cookies with values masked. Reveal one explicitly, edit its value, delete it, or clear all. `HttpOnly` cookies are sent and are masked like the rest.
- The response panel (Body, Headers, Copy, Save, Find, the in-panel history) shows `Set-Cookie` and every other value exactly as the server sent it. Cookie values never appear in logs, error messages, MCP results or reports (masked as `sid=•••; Path=/`).
- Turn the jar off with `plainwire.cookies.enabled`.

### WebSocket and SSE

A request file can set `"protocol": "websocket"` or `"protocol": "sse"` (additive to format version 1; omitted means HTTP). Pick **WS** or **SSE** in the method picker; switching keeps the host and flips the scheme (`ws://` / `wss://`).

```json
{
  "kind": "request",
  "version": 1,
  "protocol": "websocket",
  "name": "Live prices",
  "method": "GET",
  "url": "wss://{{host}}/prices",
  "headers": [{ "name": "Authorization", "value": "Bearer {{TOKEN}}" }],
  "websocket": { "subprotocols": ["v2.prices"] },
  "body": { "type": "json", "content": "{ \"subscribe\": \"BTC\" }" }
}
```

- **WebSocket:** headers, auth (basic, bearer, API key header, OAuth2 client credentials), environments and `.env` variables, subprotocols, connect timeout and Verify TLS (off is loudly warned). Connect / Disconnect, a Message tab (Text or JSON with the same editor, validation and Format), Send and Ping. Close code and reason are shown. Binary frames that hold UTF-8 text or JSON are shown decoded (JSON pretty-printed) with a Message / Hexdump toggle; other binary frames show a hexdump with an ASCII column. Redirects are not followed. The body is the message draft (none, text or JSON).
- **SSE:** a GET with `Accept: text/event-stream`. Events show `event`, `id`, `data` and `retry`. No automatic reconnect.
- **Timeline:** direction, kind, timestamp and size for each entry, a JSON pretty view, a text filter, All / Messages / Sent / Received, copy one entry or all, and clear. It is rendered as plain text (never HTML). The last 2000 entries are kept in memory and come back when the editor reloads; nothing is written to disk.
- **Safety:** the same host confirmation gate as HTTP runs before connecting, and unresolved `{{variables}}` block the connect with a message naming them. Secrets are registered before connecting. Incoming messages, response headers and metadata, and server close reasons are shown in your own request panel as received, the same as the HTTP response panel. Messages you send are shown as typed, with the values of secret-named variables they use masked. Errors and the handshake request (your auth header) stay masked, and MCP stream results are always masked.
- **Not yet:** assertions on messages, Socket.IO, and the CLI. `plainwire run` and Run Collection report WebSocket and SSE requests as **SKIPPED** (table, JSON and JUnit) and never connect. Copy as cURL works for SSE (adds `-N`); WebSocket has no snippet export.

## Importing existing collections

Plainwire imports Thunder Client and Postman collections and environments, and OpenAPI 3.0 / 3.1 or Swagger 2.0 descriptions.

It also imports:

- **Insomnia** exports: v4 JSON and v5 YAML.
- **HAR** captures from browser DevTools or proxies. Requests are grouped by host. Responses, browser-only headers and file parts are not imported, and the import says so.
- **Bruno** collection folders (the folder that contains `bruno.json`).

Use **Plainwire: Import** and pick the format, or choose "Any supported file(s)". Insomnia template tags such as `{% uuid %}`, Bruno and Insomnia scripts, and auth types other than basic, bearer, digest and API key are reported for each request and not converted.

The importer only **reads** the source. It never modifies or deletes Thunder Client or Postman data, and never overwrites existing files in your workspace (a second import of the same collection lands in `name-2/`). A summary with counts, plus everything that was skipped, is written to the **Plainwire** output channel.

**Preview before writing.** Every import first opens an **Import preview** and writes nothing until you press **Import**. The preview lists:

- every file that will be created, with its exact path;
- name conflicts, with the new name each one will get (for example, a collection folder that will be written as `pets-api-2/`, or an environment added as `dev-2`);
- the `.env` files and variable *names* that secrets will move to, including names that are already present and will be left unchanged;
- variables you need to fill in, warnings and skipped items.

**Cancel** (or closing the panel) writes nothing. The preview is a dry run of the same code that does the import, so the paths match. If the workspace changes in between, the final report says so and lists what was actually written.

Postman and Thunder Client have no WebSocket request type in their exports. An item whose URL starts with `ws://` or `wss://` is imported as a WebSocket request (a `Sec-WebSocket-Protocol` header becomes the subprotocol list; methods other than GET, form bodies and test assertions are dropped and reported). A GET with `Accept: text/event-stream` and no body is imported as an SSE request. Each mapping is listed in the import output.

Secret handling during import:

- Literal bearer tokens, basic-auth passwords and values of headers like `Authorization`, `X-API-Key` and `Cookie` are replaced with `{{VARIABLE}}` placeholders. The values are appended to `.env` (existing keys are never changed).
- Environment variables that look secret (`token`, `secret`, `password`, `apiKey`...) or are marked secret by Postman go to `.env.<environment>` instead of `environments.json`.

### Importing from local VS Code extension data

Run **Plainwire: Import from Thunder Client**. It looks for Thunder Client data automatically:

- the extension's global storage for VS Code, VS Code Insiders, VSCodium, Cursor and Windsurf (`.../User/globalStorage/rangav.vscode-thunder-client`)
- `thunder-tests/` in your open workspace folders (the "save to workspace" option)
- the `thunder-client.customLocation` setting, if set

You can also pick an exported collection/environment JSON file or a data folder by hand.

Supported Thunder Client storage layouts:

| Layout | Files |
| --- | --- |
| Exports | exported collection and environment JSON files (`"client": "Thunder Client"`) |
| Legacy | `thunderCollection.json`, `thunderclient.json`, `thunderEnvironment.json` |
| Split files (v3) | `collections/tc_col_*.json`, `environments/tc_env_*.json` |
| Folder tree (v4) | `collections/<collection>/_info.json`, sub-folders, one JSON per request |

Converted: folders (nested), request order, method, URL, query and path params, headers (including disabled ones), JSON/text/XML/form/GraphQL bodies, none/basic/bearer auth including **inherited** folder and collection auth, OAuth2 client credentials auth, collection/folder headers and `baseUrl`, tests (status code, response time, body contains, Content-Type and other headers, `json.*` queries for equal/not equal/type/is JSON, inherited folder tests) as declarative assertions, and request notes.

Not converted yet (reported in the output, per request): OAuth2 grants other than client credentials, AWS/NTLM/other auth types, file fields in form-data, binary bodies, pre/post-request scripts, tests that cannot be expressed declaratively (for example `set-env-var` or `.length` comparisons), and environment variables Thunder Client stored **encrypted** (their names are listed so you can add values to `.env.<environment>`).

### Importing collection v2.1 exports

Run **Plainwire: Import Postman Collection / Environment** and select a collection exported as **v2.1** (v2.0 also works) and/or environment files.

Converted: nested folders, URL (string or object form) with query params and `:path` variables, headers, raw/urlencoded/form-data/GraphQL bodies, `noauth`/basic/bearer auth with collection and folder inheritance, API key auth (as a header or query param), Digest and AWS Signature v4 auth (secrets moved to `.env`), OAuth2 client credentials auth (secret moved to `.env`), simple `pm.test` / `pm.expect` checks on status, headers, response time, body text and JSON fields as declarative assertions (scripts are pattern-matched, never run; a script with control flow is not partially converted), collection variables (as an environment) and environment files (secret-typed values go to `.env.<environment>`).

Not converted yet (reported per request): pre-request and folder/collection scripts, test statements outside the recognised patterns, OAuth2 grants other than client credentials, NTLM, Hawk and other auth types, file uploads, saved example responses. Postman v1 collections are refused with a message to re-export as v2.1.

### Importing OpenAPI 3.0 / 3.1

Run **Plainwire: Import OpenAPI (3.0 / 3.1)** and pick a JSON or YAML file. Running the import again lands in a new folder (`name-2/`). To pick up later spec changes without losing your edits, use **Plainwire: Sync with OpenAPI File...** instead ([docs/OPENAPI_SYNC.md](docs/OPENAPI_SYNC.md)).

- **Requests:** one per operation, grouped into folders by its first tag (untagged operations go in the collection root). Named from `summary`, then `operationId`, then `METHOD /path`. The description, `operationId` and deprecation go in the request notes.
- **Servers:** each one becomes an environment with `baseUrl` (server variables take their defaults). Request URLs are `{{baseUrl}}/path`. With no servers, an environment with `http://localhost` is created.
- **Parameters:** path, query, header and cookie parameters get their `example`, first named example, `default` or first `enum` value. Optional parameters without a value are added disabled. A path parameter with no example stays `{{name}}`, so Send names it until you fill it in.
- **Bodies:** the media type example, or a sample generated from the schema (read-only properties skipped). JSON (including `+json` types), form-urlencoded, multipart (binary properties become file fields to choose), XML, text and file bodies.
- **Security schemes:** HTTP basic and bearer, API keys (header, query, cookie) and OAuth2 client credentials become auth that uses `{{PLACEHOLDER}}` variables, for example `{{BEARER_AUTH_TOKEN}}`. Those names are added to `.env` as commented `# NAME=` lines. Uncomment them and fill in the values. No secret is ever written to a committed file. Other OAuth2 flows and OpenID Connect become a bearer token placeholder, with a warning.
- **Warnings (in the output):** callbacks, response links and webhooks are skipped, `oneOf` / `anyOf` / discriminator / complex `allOf` samples are best-effort, TRACE operations, extra content types, alternative security requirements, path- or operation-level servers.
- **Safety:** only the file you pick is read. `$ref`s to other files or URLs are never followed (they are reported), YAML is parsed with the safe schema, and files over 20 MB are refused. Swagger 2.0 (JSON or YAML) is converted to OpenAPI 3 in memory with swagger2openapi and then imported the same way; the import report notes the conversion.

### Real-world importer validation

The importers are tested against 33 public sources (11 Thunder Client export files, 7 Thunder data folders, 15 Postman collections) from permissively licensed GitHub repositories (MIT, MIT-0, Apache-2.0, Unlicense), sanitized of secrets. Source URLs, commits, licenses and sanitization notes are in [`test/fixtures/real/README.md`](test/fixtures/real/README.md). For each file the tests check request counts match the source, every lossy feature is reported, and the written files are schema-valid with no literal secrets.

## Scripts (pre/post-request)

The Scripts tab holds JavaScript that runs before and after a send. It uses `pw.variables`, `pw.request`, `pw.response`, `pw.test` and `pw.expect`, a subset of Postman's `pm.*`. The file field is `"scripts": {"pre": "...", "post": "..."}`.

- Scripts run in a `vm` sandbox with a 1 s limit and no file, network or process access.
- A pre-request error stops the send.
- Post-request tests appear as checks in the response panel's **Tests** tab; `console.log` output is in the **Script logs** tab.
- The editors are full-width code editors with JavaScript highlighting.
- Secrets are masked in script logs.
- `vm` is not a hard security boundary, so only run collections you trust.
- The CLI does not run scripts and warns when a request has them.

Details are in [docs/SCRIPTING.md](docs/SCRIPTING.md).

## Collection runner

Click the run icon on a folder (or **Plainwire: Run Collection**). Requests run one after another in tree order using the active environment. A request passes when the status equals its expected status (set in the editor's **Settings** tab), or is any 2xx when none is set. Results appear in a panel. Close the panel to stop the run.

**Run Collection with Data / Iterations...** runs the collection once per row of a CSV or JSON data file (columns become `{{variables}}`) or N times, optionally several iterations in parallel. Captured values chain within an iteration only. After a run, **Export HTML Report** saves a standalone, script-free report. Details: [docs/DATA_RUNS.md](docs/DATA_RUNS.md).

### Importing from cURL

Run **Plainwire: Import from cURL** with a command on the clipboard (or paste one). The command is parsed, never executed. Bearer tokens, basic-auth passwords and secret-looking headers are moved to `.env` like the other importers. Secrets in the URL query string or body are not detected - check them before committing. **Copy as cURL** leaves `{{variables}}` unresolved, so values from `.env` never reach the clipboard.

### License

Plainwire's core is free forever. A future Pro tier will use an offline license key (**Plainwire: Enter License Key...**). It is checked on your machine with Ed25519 and stored in VS Code secret storage. It never phones home, and a missing or expired key simply means the free plan. Details: [docs/LICENSING.md](docs/LICENSING.md).

### OpenAPI sync

**Plainwire: Sync with OpenAPI File...** re-imports an updated spec into a collection imported from OpenAPI. Fields you have not edited take the spec's changes. Fields changed on both sides keep your version and are reported as conflicts. New operations are added, and removed ones are listed (never deleted). You get a preview before anything is written. Details: [docs/OPENAPI_SYNC.md](docs/OPENAPI_SYNC.md).

### Mock server

**Plainwire: Start Mock Server...** serves your request files (each request's **Mock response** from the Settings tab, matched by method and path) or an OpenAPI file (examples, or samples generated from schemas; `Prefer: code=404` picks another documented status) on `127.0.0.1` only. CORS is answered for loopback origins. Click the `Mock :port` status bar item to stop. Details: [docs/MOCK.md](docs/MOCK.md).

## Command line runner (CLI)

`plainwire` is a small, free Go binary that runs the same request files outside VS Code, for example in CI. No account, no telemetry, and no network traffic except the requests you run.

### Install

From source (Go 1.26 or newer; `cli/go.mod` pins toolchain go1.27.5, which `go` downloads automatically, for the latest standard-library security fixes):

```sh
cd cli && go build -o plainwire ./cmd/plainwire
```

`go install github.com/Shuraim66/plainwire/cli/cmd/plainwire@latest` will work once the repository is public.

### Usage

```sh
plainwire run                                   # every request under ./plainwire
plainwire run plainwire/users                         # one folder
plainwire run plainwire/users/get-user.json           # one request file
plainwire run --env staging --allow-host https://staging.example.com
plainwire run --env ci --var-from-env API_TOKEN --reporter junit --output reports/plainwire.xml
plainwire version
```

| Flag | Meaning |
| --- | --- |
| `--env name` | Environment from `environments.json`; also loads `.env.<name>` |
| `--environments path` | `environments.json` to use (default: nearest one from the run path up to `--root`) |
| `--root dir` | Project dir holding `.env` files (default: current directory) |
| `--var key=value` | Set a variable (repeatable, highest precedence) |
| `--var-from-env NAME` | Copy process environment variable `NAME` into variables (repeatable) |
| `--allow-host origin` | Only send to this origin, e.g. `https://api.example.com` (repeatable) |
| `--allow-unresolved` | Send unresolved `{{variables}}` literally instead of failing the request |
| `--reporter format` | `table` (default), `json`, `junit` or `html` |
| `--output file` | Write the json/junit/html report to a file (default: stdout) |
| `--data file` | CSV or JSON data file: one iteration per row, columns become `{{variables}}` ([docs/DATA_RUNS.md](docs/DATA_RUNS.md)) |
| `--iterations n` | Run the collection n times (default: one per data row, or 1) |
| `--parallel n` | Run up to n iterations at the same time (1 to 16) |
| `--timeout d` | Per-request timeout (default `30s`) |
| `--verbose` | Show masked request/response summaries |

### Load testing

`plainwire load <path> --vus 10 --duration 30s --rps 50` runs the requests in a loop with virtual users and reports req/s, HTTP error rate, failed-check rate (good status, failing assertion or script) and latency p50/p95/p99. Only against hosts you own: non-loopback origins must be pinned with `--allow-host` or confirmed by typing `yes`. Profiles: `--profile fixed|ramp|spike|peak`, `--iterations`, `--think-time`, and `--threshold-p95 <ms>` (exit 1 when p95 is above it). Hard caps: 1,000 VUs (above 100 a high-load warning), 10 minutes, 1000 req/s. In VS Code, right-click a folder or request and choose **Load Test...** (or **Load Test** in the request editor). The panel has the same profiles, caps and host rule (loopback runs directly, other hosts need a confirmation, and more than 100 VUs always asks), a live chart of VUs, req/s and a latency metric of your choice (Avg, Min, Max, 99th, 95th, 90th) updated every second, summary cards (total requests, req/s, avg response, HTTP error rate, failed checks), a p95 PASS/FAIL verdict, a per-request table, a Stop button and a History of runs (click one to reopen its chart and tables, tick several to compare). Dynamic variables such as `{{$uuid}}` and `{{$vu}}` are fresh per request ([docs/VARIABLES.md](docs/VARIABLES.md#dynamic-variables)). Details and the differences from the CLI: [docs/LOAD.md](docs/LOAD.md).

**WebSocket load test.** On a WebSocket request, **Load Test** opens the same panel with connections as the virtual users: the same profiles, a send interval, a message template with `{{vars}}` and `{{$uuid}}` / `{{$vu}}` / `{{$iteration}}`, optional echo matching for latency, cards for connections, messages sent and received, msg/s, errors, disconnects and p95, the chart, and History and Compare. The host gate and caps are the same (1000 connections, a warning above 100, at most 1000 msg/s in total), and Stop closes every connection cleanly. Socket.IO, SSE and gRPC load tests are not supported. Details: [docs/LOAD.md](docs/LOAD.md#websocket-load-test).

### Order, variables and results

- **Order** matches the extension's tree. Files and folders starting with `.`, `node_modules` and `.git` are skipped, and only `*.json` files with `"kind": "request"` count. Within a folder, requests come first, sorted by `seq` ascending (missing `seq` last), ties by name (case-insensitive). Files that fail to load sort by file name as if `seq` were missing. Sub-folders follow, alphabetically, each run depth-first.
- **Variable precedence** (first match wins): values captured earlier in the run (`capture`, see [Variable chaining](#variable-chaining-capture)) > `--var` > `--var-from-env` > `.env.<env>` > `environments.json[env]` > `.env`. The process environment is never read implicitly, so CI secrets don't leak into requests unless you name them with `--var-from-env`.
- A request with an unresolved `{{variable}}` fails without being sent, unless `--allow-unresolved` is given.
- A request **passes** when its status equals its expected status (the editor's **Settings** tab), or is any 2xx when none is set. Network and safety errors always fail.
- **Exit codes**: `0` all passed, `1` any request failed, `2` usage or configuration error (bad flag, unreadable environments, no request files).
- **Reporters**: `table` for humans, `json` and `junit` for tools, `html` for a standalone report to share. Use `--output` to write them to a file.
- **`--strict-tls`** verifies TLS certificates even for requests that set `"verifySsl": false` (they are otherwise sent with a WARNING on stderr and in the report). **`--allow-files-outside-root`** lets file uploads read outside `--root` (refused by default). Per-request `settings.timeoutMs`, `followRedirects` and `maxRedirects` override `--timeout` and the defaults.
- **`--cookies`** keeps cookies from `Set-Cookie` for the rest of the run (in memory only, nothing written to disk), so a login request can feed later requests. Off by default so CI runs stay stateless. Same precedence as the extension: a manual `Cookie` header wins per name, and cookies are looked up per redirect hop so they never follow a cross-domain redirect. Matching uses Go's standard `net/http/cookiejar` (domain, path, Secure, expiry); unlike the extension it does not enforce `__Secure-` / `__Host-` prefixes.
- **`--verbose`** masks `Authorization`, cookies and secret-looking headers and query params entirely. Values from `.env` files and `--var-from-env` are never echoed in any output, nor are values of secret-looking names (token, key, password, auth, secret...) from `--var` or `environments.json`. Other `--var` / `environments.json` values such as `baseUrl` stay visible so reports show which host was called; keep secrets in `.env` or pass them with a secret-looking name.

### Host pinning and HTTP safety

- `--allow-host` is repeatable. Without it any host is allowed and a note is printed. When given, every other origin, including localhost and redirect targets, fails before anything is sent. **Pin hosts in CI.**
- Redirects are followed manually, at most 10. Cross-origin redirects strip secret headers, https to http is refused, and only http/https URLs are allowed.
- Responses are capped at 50 MB decoded. TLS verification is always on. Each request times out after `--timeout` (default 30s).

### GitHub Actions

```yaml
jobs:
  api-tests:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-go@v5
        with:
          go-version: '1.23'
      - name: Build plainwire CLI
        run: cd cli && go build -o "$RUNNER_TEMP/plainwire" ./cmd/plainwire
      - name: Run API requests
        env:
          API_TOKEN: ${{ secrets.API_TOKEN }}
        run: |
          mkdir -p reports
          "$RUNNER_TEMP/plainwire" run --env ci --var-from-env API_TOKEN \
            --allow-host https://api.example.com \
            --reporter junit --output reports/plainwire.xml
      - name: Upload JUnit report
        if: always()
        uses: actions/upload-artifact@v4
        with:
          name: plainwire-junit
          path: reports/plainwire.xml
```

## Folder settings (inherited headers and auth)

Right-click a folder and choose **Edit Folder Settings** to set headers and auth in `_folder.json`. Its headers are added to every request below the folder, and requests whose Auth is **Inherit** use its auth. This also works in the Go CLI. See [docs/FOLDER_SETTINGS.md](docs/FOLDER_SETTINGS.md).

## Exporting

Right-click a folder and choose **Export Collection...** (or run it from the Command Palette). The formats are:

- **Postman v2.1.** Scripts are written back as `pm.*`, and the expected status becomes a test.
- **OpenAPI 3.0**, as JSON or YAML. Servers come from the request URLs. A `{{baseUrl}}` server is resolved from the active environment's non-secret value.
- **`.http`**, for REST Client or the JetBrains HTTP Client.

Values from `.env` are never written to an export. If a request file itself contains a literal secret, that value is exported as it is. Anything the target format cannot hold is listed in the Plainwire output.

## Pre-run requests

The **Pre-run** tab runs other saved requests before this one, for example a login that captures `{{token}}`. Each one has a condition: Run always, Run only once, Run every X minutes, When variable is value, or When variable is empty. You can also clear cookies first. Host confirmation covers pre-run requests too. See [docs/PRERUN.md](docs/PRERUN.md).

## MCP server (AI agents)

Click the **plug** button (**Set up MCP**) on the Requests view toolbar (or its **...** menu, or the Command Palette) and pick Claude Code, Cursor, VS Code and/or Codex. Plainwire writes the client config into the workspace (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.codex/config.toml` as `[mcp_servers.plainwire]` with `command`/`args`; other servers and settings in those files are kept) pointing at a small launcher in the extension's storage folder. Every extension start refreshes the launcher, so the config keeps working after updates. Codex reads a project `.codex/config.toml` only when the project is trusted in Codex; otherwise copy the `[mcp_servers.plainwire]` table into `~/.codex/config.toml`. Free, no account.

Tools: `list_requests`, `run_request` (HTTP and GraphQL), `run_collection`, `get_environments`, `import` (preview unless `write: true`), and the stream tools `open_stream`, `stream_send`, `stream_read`, `stream_close`, `list_streams` (below).

**Streams (WebSocket, SSE, Socket.IO, gRPC).** `open_stream { path }` connects a saved streaming request and returns a `sessionId` plus the first events. gRPC covers unary, server-, client- and bidi-streaming methods (`message` overrides the first request message). `stream_send { sessionId, message }` sends a WebSocket text message, a Socket.IO event (`event`; `json: true` parses a string message as JSON) or one more gRPC client/bidi message (`end: true` half-closes). `message` may be a string or a JSON object/array, e.g. `{"action":"subscribe"}`: objects are serialized to JSON text for WebSocket, sent as a JSON payload for Socket.IO and used as the request message for gRPC; `json: {...}` is accepted as the same thing. Secret variables are refused in messages, including inside object values. SSE is receive-only. `stream_read { sessionId, waitMs?, after?, max? }` returns events (received, sent, open, close, error, info) after a cursor, waiting up to `waitMs` for something new. `stream_close { sessionId }` closes and returns unread events. `list_streams` shows sessions and limits. Limits: 8 sessions; 500 events kept per session (older ones are dropped and counted); 8 KB of text per event; 30 s longest wait per call; a session idle for 5 minutes is closed and forgotten; 30 minutes is the maximum lifetime. Sessions close when the agent disconnects. Pre/post scripts and pre-run requests are not run for streams.

Safety rules enforced by the server (not by the agent):
- Only loopback hosts are contacted, plus origins you list in `.plainwire/mcp.json` as `"allowedHosts": ["https://api.example.com"]`. Every hop is checked: redirects, OAuth2 token URLs and URLs built from captured values. No tool can change the list.
- Secret values (`.env` values, secret-named environment variables, auth tokens and credentials) are masked as `<masked>` in every result, errors included. Sensitive response headers (Authorization, Cookie, Set-Cookie, token/key/secret names) are masked by name. Tokens the server mints in a response or stream message (login and refresh responses, a token sent over a WebSocket) are masked by shape: any JWT, and the values of token-named fields such as `access_token`, `refresh_token`, `id_token`, `token`, `apiKey`, `client_secret` and `password`, in JSON or form-encoded text (`token_type`, `expires_in` and similar stay readable). This applies to MCP results only; the request panel shows responses as received.
- Paths stay inside the requests folder (symlinks resolved); imports read only files inside the workspace.
- Cookies: the extension's MCP server keeps `Set-Cookie` cookies in memory for the life of the server process. Cookie values are masked in results and are never written to disk. A request's `preRun.clearCookies` empties the jar.
- Streams: the connect URL is gated (ws/wss, grpc/grpcs and http/https are separate origins, so list `wss://api.example.com` to allow it). SSE redirects are gated hop by hop. WebSocket and Socket.IO never follow redirects. Every event, error and handshake line is masked. A message written by the agent cannot use secret variables (`.env` values or secret-named variables); saved requests can. mTLS certificate and `.proto` files are read only from inside the workspace.

**Without VS Code: `plainwire mcp`.** The Go CLI has the same server on stdio: `plainwire mcp --workspace . [--env dev] [--allow-host https://api.example.com]`. Same tools minus `import` (the importers live in the extension) and the stream tools (the CLI has no WebSocket, SSE, Socket.IO or gRPC client; streaming requests answer with a pointer to the extension's server), same host gate (loopback plus `.plainwire/mcp.json` `allowedHosts` and `--allow-host`, checked on every hop) and the same secret masking (the CLI prints `****`). The CLI does not run pre/post scripts; results carry a warning when a request has them. Client config example: `{"mcpServers":{"plainwire":{"command":"plainwire","args":["mcp","--workspace","/path/to/repo"]}}}`.

## Security notes

- Only `http`/`https` (plus `ws`/`wss` and `grpc`/`grpcs` for those request types) URLs are sent. Redirects are followed manually (max 10): a redirect to another origin drops all headers except `Accept`, `Accept-Language`, `User-Agent`, `Content-Type` and `Cache-Control`, and an `https` to `http` downgrade is refused.
- Response bodies are capped at 50 MB after decompression.
- TLS certificate checks are on by default. A request can turn them off for itself only (`settings.verifySsl: false`); this is always loudly marked, and OAuth2 token requests always verify.
- Opening a repository never sends a request.
- **First send to a new host asks first** (HTTP, WebSocket, SSE, Socket.IO, gRPC, GraphQL schema fetch and OAuth2 token/sign-in endpoints). A request file from someone else can reference any `{{variable}}` in your `.env` or environments. Before Send, Run Collection or running all requests, Plainwire resolves the final URL (after variable substitution) and checks its origin (scheme + host + port). If the origin is not trusted in this workspace, a modal dialog names the host, the request(s) and the environment variable *names* the request uses (never their values). Choose **Allow once**, **Always allow this host** or **Cancel** (nothing is sent). A run asks once for all new hosts before any request goes out.
  - Trusted hosts are stored in VS Code's per-workspace storage, not in a file in the repo, so a shared repository cannot pre-trust a host. Review or remove them with **Plainwire: Manage Trusted Hosts**.
  - `localhost`, `127.0.0.1` and `[::1]` (any port) are trusted by default: they are your own machine, local dev servers are the most common target, and prompting for them would train people to click through the dialog. They are shown as built-in in Manage Trusted Hosts.
  - Redirects are not prompted mid-flight. A redirect to another origin already drops `Authorization`, cookies and custom headers (see above), so secrets in headers do not follow it. Values placed in the URL or body of the original request go only to the confirmed host.
  - `plainwire.confirmNewHosts` (default `true`) turns this off. Disabling it removes the protection. It is a user-level setting, so a repository's `.vscode/settings.json` cannot disable it.

## Privacy details

- No account, no sign-in, no license server.
- No telemetry or analytics of any kind.
- No network traffic except the requests you send.
- Cookies from responses are stored in VS Code SecretStorage on your machine only (see Cookies), never in workspace files. Turn off with `plainwire.cookies.enabled`.
- Response history is kept **in memory only** (last 20 per editor, configurable) and is gone when you close the editor.
- Secrets go to `.env` / `.env.<environment>` files, never into the requests folder; the importers move secrets they find there automatically.
- Works offline. Your data is the files in your repo.

## Compared with account-based API clients

| | Plainwire | Typical account-based API client |
| --- | --- | --- |
| Account or sign-in required | No | Often, at least for sync or teams |
| Where requests are stored | Plain JSON files in your repo | App storage or vendor cloud |
| Review changes in git / pull requests | Yes, one small file per request | Usually via export |
| Telemetry | None | Varies |
| Network traffic | Only the requests you send | Sync, analytics, license checks may apply |
| Works offline | Yes | Varies |
| Response history | In memory only | Often persisted or synced |
| Secrets | `.env` files kept out of git | Vendor vault or app storage |
| Price of file storage | Free, never paywalled | Sometimes a paid feature |

Plainwire deliberately has no cloud sync and no account (see the importer notes for what is skipped). A factual, dated comparison with Thunder Client, Bruno and Postman is in [docs/COMPARISON.md](docs/COMPARISON.md); migration guides: [from Thunder Client](docs/MIGRATING_FROM_THUNDER.md), [from Postman](docs/MIGRATING_FROM_POSTMAN.md).

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `plainwire.requestsFolder` | `plainwire/` | Workspace-relative folder holding request files. |
| `plainwire.timeoutMs` | `30000` | Request timeout in milliseconds. |
| `plainwire.historySize` | `20` | Responses kept in memory per editor. |
| `plainwire.cookies.enabled` | `true` | Store cookies from responses per environment (SecretStorage) and send matching cookies. |
| `plainwire.proxy` | (empty) | Proxy URL: `http://`, `https://`, `socks5://` or `socks5h://`. Application (user) scope. Credentials go in SecretStorage via **Set Proxy Credentials**. See [docs/PROXY.md](docs/PROXY.md). |
| `plainwire.proxyBypass` | `[]` | Hosts that connect directly (NO_PROXY syntax): `example.com` and its subdomains, `.corp`, `*.corp`, `10.0.0.5`, `host:8080`, `*`. |
| `plainwire.proxyFromEnvironment` | `true` | Also use VS Code `http.proxy` / `http.noProxy` and `HTTPS_PROXY` / `HTTP_PROXY` / `ALL_PROXY` / `NO_PROXY`. |
| `plainwire.confirmNewHosts` | `true` | Ask before the first send to a host not yet trusted in this workspace. User-level only. Disabling removes the protection. |

## Development

```
npm install
npm run compile     # esbuild bundle -> dist/extension.js
npm test            # vitest unit tests
npm run lint
npx vsce package    # use Node 20 LTS for packaging
```

## License

MIT. Thunder Client and Postman are trademarks of their respective owners. This project is not affiliated with or endorsed by them; the importers read their documented/observed file formats for interoperability only.

## Does Plainwire support gRPC?

Yes. Plainwire supports gRPC unary, server-streaming, client-streaming and
bidirectional streaming, with server reflection, .proto files, mTLS and
health checks.

## Does Plainwire have a CLI for CI?

Yes. The Go CLI runs the same request files in CI: `plainwire run` with
table, JSON, JUnit or HTML output and proper exit codes. `plainwire mcp`
runs the MCP server from the terminal. Note: pre/post-request scripts run in
the extension; the CLI warns instead of executing them.

## Does Plainwire work in Cursor or VSCodium?

Yes. Plainwire is published on Open VSX, so it installs in Cursor, VSCodium
and other Open VSX editors, as well as VS Code from the Marketplace.

## Does Plainwire support scripting?

Yes, free. Pre/post-request JavaScript with a `pw.*` API, automatic
conversion of Postman `pm.*` scripts, and declarative assertions on status,
headers and JSON fields.

## Does Plainwire have load testing?

Yes. Fixed, ramp, spike and peak profiles for HTTP and WebSocket, with a
live chart of virtual users, requests per second, p95 latency and errors.

## Which protocols does Plainwire support?

REST, GraphQL (visual query builder, explorer, subscriptions), gRPC
(unary through bidirectional streaming), WebSocket, Server-Sent Events and
Socket.IO.

## Does Plainwire need an account?

No. No account, no sign-in, no telemetry. Plainwire works fully offline.

## How much does Plainwire cost?

Plainwire is free and MIT-licensed.

## Where are my requests stored?

One plain JSON file per request under `plainwire/` in your repo. Folders are
collections. They commit, diff and review like code. Secrets live in `.env`
files that stay out of git.

## Can I import from Thunder Client, Postman or Bruno?

Yes. Plainwire imports Thunder Client, Postman, Insomnia, Bruno, HAR,
OpenAPI/Swagger and cURL, and exports to Postman, OpenAPI and .http. Secrets
are extracted to `.env` files, never written into request files.

## Does Plainwire have an MCP server for AI agents?

Yes, built in. One button writes the MCP config for Claude Code, Cursor,
VS Code or Codex. Agents can list and run your saved requests and open
WebSocket, SSE, Socket.IO and gRPC streams, with secret masking and host
gating enforced.

## Does Plainwire have a mock server?

Yes. It serves your request files or an OpenAPI file on 127.0.0.1.

## Is Plainwire a REST-only tool?

No. REST is one of six protocols Plainwire supports, alongside GraphQL,
gRPC, WebSocket, SSE and Socket.IO, plus load testing, scripting, a CLI and
an MCP server.

