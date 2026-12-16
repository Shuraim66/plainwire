# Window 2 build: items 1-4 DONE (one gap: no Go `plainwire mcp`), parked items 5a-5d DONE. GUI not hand-tested.

Wed 2026-12-16, started about 05:00 PKT and finished about 05:16 PKT. This was well before the 06:40 park time and before the usage limit. All work is committed locally, with one commit per item. Nothing was pushed or published, and no commit has a co-author or Claude trailer.

## Model split
- **Coordinator: claude-opus-5-5, solo.** It did all of the design, code, tests and docs, plus the MCP security review.
- **Sonnet subagents: 0.** Running solo cost less usage than handing work over.

## Items

| # | Item | Status | Commit |
| --- | --- | --- | --- |
| 1 | GraphQL visual query builder | DONE (GUI unverified) | `1a149d4` |
| 3 | Local schema file (SDL or introspection JSON) | DONE | `1a149d4`, the same commit as item 1 because the two share the builder |
| 4 | MCP server (free) | DONE, except CLI parity (see gaps) | `b0b3aa9` |
| 2 | GraphQL subscriptions over WebSocket | DONE (GUI unverified) | `39a0844` |
| 5a | `{{$iteration}}` is the data-row number | DONE (TS and Go) | `526668d` |
| 5b | Activity entries for runner, load and streams | DONE | `40e6801` |
| 5c | gRPC and Socket.IO auto-generated header lists | DONE | `8b77c9a` |
| 5d | Sidebar: Environments and Activity collapsed by default | DONE | `3bd34cf` |
| Docs | README MCP section, CHANGELOG | DONE | the docs commit after `3bd34cf` |

The work was done in the order 1+3, 4, 2, so the most valuable work landed first.

### 1 and 3. GraphQL builder and local schema
- **New pure module** `src/webview/gqlBuilder.ts`:
  - **Text to tree:** parses the query and collects the checked paths and arguments.
  - **Tree to text:** changes only the selection set of the first operation of that kind, then prints it. Fragments, variable definitions, directives and other operations are kept.
  - **Arguments:** typed inline as GraphQL literals (`"x"`, `1`, `$var`). An empty value removes the argument.
- **UI:** Explorer now has two modes, **Builder** (the default) and **Browse** (the old explorer).
  - Checkboxes with expand and collapse.
  - Argument inputs appear under a checked field.
  - When you edit the query, the ticks update after 250 ms.
  - If the query does not parse, a note is shown and the boxes are disabled.
- **Schema file:** the "Schema file..." button opens a file dialog on the host (5 MB cap). The webview parses the file as SDL or introspection JSON, and the session schema cache stores it per request URL.
- **Honest limits:**
  - Rebuilding reformats the query and drops comments.
  - Fields inside fragments are not shown as ticked and are never edited.
  - Aliases are matched by field name.
  - Variables used in arguments are not declared automatically.
  - The schema file is not saved in the request file. You reload it once per session.
- **Tests:**
  - `test/graphql-builder.test.ts` (13): both sync directions, nested fields, arguments, fragments and variables not clobbered, parse errors, SDL and JSON schema parsing and errors.
  - `test/webview-gql-builder.test.ts`: the builder in the happy-dom editor, including the schema-file message.

### 4. MCP server (security reviewed by Opus)
**Files:**
- `src/mcp/tools.ts`: the tools and the security rules;
- `src/mcp/server.ts`: JSON-RPC 2.0 over newline-delimited stdio, with no SDK and no new dependency;
- `src/mcp/setup.ts`: the shim and the client configs.

The server is bundled as `dist/mcp.js`, which is in the VSIX.

**Tools:** `list_requests`, `run_request` (HTTP and GraphQL), `run_collection`, `get_environments`, and `import` (a preview unless `write: true`).

**Security review and enforcement:**
- **Host gate.** Every hop is checked in a wrapped `Sender` right before it is sent. That covers the request URL after variables are filled in, OAuth2 token URLs, each redirect, and hosts introduced mid-collection by captured values. A test covers the captured-value case.
  - Redirects are followed by hand, so every hop is checked. Cross-origin hops drop secret headers through the existing `redirectHop`.
  - Allowed hosts: loopback, plus origins listed in `.plainwire/mcp.json` `allowedHosts` or given with `--allow-host`. No tool writes that file.
  - A refused host shows up as a per-request error response with nothing sent.
- **Secret masking.** These values are registered in a redactor:
  - every `.env*` value;
  - environment values whose names look secret;
  - resolved auth fields and sensitive headers;
  - the tokens the existing executor registers.

  The final serialized text of **every** tool result is redacted, errors included. JSON-escaped forms are registered too. Sensitive response header values are masked by header name.

  The tests plant secrets and check that they never appear in any tool output: echoed in the body, in a header, in Set-Cookie, in a 5xx error, and in a refused URL.
- **Paths.** `realpath` containment inside the requests folder:
  - absolute paths, `..`, symlinked files and symlinked directories are refused;
  - `environments.json` is not runnable;
  - the collection runner skips files outside the folder that it reaches through a symlinked sub-folder;
  - the import source must be inside the workspace;
  - imports write through the existing confined writer, and secrets go to `.env`.
- **Known limits:**
  - Secrets shorter than 4 characters are not masked (an existing Redactor rule).
  - A secret kept under a non-secret variable name in `environments.json` is shown by `get_environments`. Imports move secrets to `.env`, which is always masked.
  - WebSocket, SSE, Socket.IO and gRPC requests are refused over MCP.
  - Cookies are not kept between MCP calls.

**Setup command and shim:**
- The "Plainwire: Set up MCP" command merges a `plainwire` entry into `.mcp.json`, `.cursor/mcp.json` or `.vscode/mcp.json` and keeps any other servers in those files. On first use it also creates `.plainwire/mcp.json` with `{"allowedHosts": []}`.
- The shim lives at `<globalStorage>/mcp/plainwire-mcp` (`.cmd` on Windows). It runs `ELECTRON_RUN_AS_NODE=1 <editor runtime> <ext>/dist/mcp.js`. Every activation rewrites it, so the path in client configs never changes.

**Tests:** `test/mcp.test.ts` (16):
- the handshake, over a PassThrough stream and over the real stdio of a bundled server;
- each tool end to end against a local server;
- masking, the host gate (direct, redirect and captured-value cases), path containment, import;
- config writing for the 3 clients in temp folders;
- shim stability across an extension update.

### 2. GraphQL subscriptions
- `src/stream/graphqlWs.ts` implements the graphql-transport-ws protocol on top of the existing `WsSession`. TLS, no redirects, size caps and redaction work as for WebSocket requests.
- Message flow: `connection_init`, then `ack`, then `subscribe`. Each `next` becomes an event in the timeline. A `ping` is answered with `pong`. Server `error` messages are shown as received. On `complete` the socket closes. Stop sends `complete`, then closes.
- In the GraphQL toolbar, a **Subscribe** button appears when the query contains a subscription. While a subscription is live, it becomes **Stop subscription**. The response pane shows the stream timeline, labelled "GraphQL subscription", until the next Send.
- The host confirmation uses the `ws(s)://` origin. `{{vars}}` in the query and variables are filled in, and unresolved ones block the subscribe.
- **Not supported:** the legacy `subscriptions-transport-ws` protocol (subprotocol `graphql-ws`).
- **Tests:**
  - `test/graphql-ws.test.ts` (5) against a local WS GraphQL server: the flow, masking, stop, the error payload, connection refused;
  - 2 webview tests for Subscribe and Stop.

### 5. Parked items
- **5a.** `{{$iteration}}` is the data-row number when a data file is used, and the iteration number otherwise. A variable or data column named `$iteration` wins. Tests in TS and Go.
- **5b.** Activity entries gained a `source` field (`runner`, `load` or `stream`; editor sends have none). The view shows a `[source]` label and supports a `source:` filter.
  - Runner: one entry per result.
  - Load: one entry per run.
  - Streams: one entry when the connection opens, or when it fails before opening. This covers WS, SSE, Socket.IO, gRPC and GraphQL subscriptions.
  - Tests cover the model. The host wiring has no direct test because it needs the vscode API.
- **5c.** The Headers tab lists, read-only:
  - gRPC metadata: pseudo-headers, content-type, te, user-agent `grpc-node-js/1.14.7`, grpc-accept-encoding, grpc-timeout;
  - Socket.IO handshake: Upgrade, Sec-WebSocket-*, EIO=4, transport.

  These are fixed lists of what the libraries add, not captured from the wire.
- **5d.** The Environments and Activity views start collapsed (`visibility: collapsed`), so Requests gets the space. This only applies on first run; after that VS Code keeps the user's own layout. There is still no "size to content" API.

## Counts

| | Before (35cda62) | After |
| --- | --- | --- |
| TS tests | 930 in 64 files | **971 in 69 files**, all passing |
| Go tests (top-level `--- PASS`) | 122 | **123**, all packages ok |
| typecheck / lint / go vet | clean | clean |
| smoke | 42/42 commands | **43/43** |
| VSIX | 1,652,261 bytes | **1,826,317 bytes** (40 files; `dist/mcp.js` added) |

No new dependencies were added, in TS or Go.

## VSIX and install
- `plainwire-0.1.0.vsix` is 1,826,317 bytes, built with `npm run package`.
- **Isolated install:** `code --user-data-dir <tmp>/ud --extensions-dir <tmp>/ext --install-extension plainwire-0.1.0.vsix` succeeded, and the extension is listed as `shuraim.plainwire@0.1.0`.
- The installed `dist/mcp.js` answered `initialize` and `tools/list` over stdio when run with node.

## Gaps and FAILs (honest)
- **No `plainwire mcp` in the Go CLI.** It is not built, and the Go CLI has no importers, so even a port would lack `import`. The MCP server ships only inside the extension, started through the shim.
- **Shim under the real editor runtime not tested.** `ELECTRON_RUN_AS_NODE` with VS Code's own binary was not run here, because `code` on this machine is a snap wrapper. Risk: with snap or other auto-updating installs, the runtime path in the shim can go stale between an editor update and the next extension activation.
- **No direct tests for the vscode-dependent host code.** `graphqlSchemaFile`, `gqlSubscribe`, the `setupMcp` command and the Activity hooks in the runner, load panel and streams are only covered through the pure modules and the webview harness.

## Not verified in a real GUI (Shuraim)
1. GraphQL Explorer > Builder: tick fields, type arguments, edit the query, and check the ticks follow.
2. "Schema file..." with a `.graphql` file.
3. Subscribe and Stop against a real graphql-ws server.
4. "Plainwire: Set up MCP", then use it from Claude Code or Cursor: `list_requests`, and `run_request` against a localhost API. Also check that a non-allowlisted host is refused.
5. Activity entries from a runner run, a load run and a WebSocket connect.
6. The gRPC and Socket.IO Headers tab lists.
7. On a fresh profile, the Environments and Activity views start collapsed.

## Parked for Window 3 / resume list
- Scripting engine and the pre-run chaining UI (planned for Window 3).
- `plainwire mcp` in the Go CLI (needs a Go importer, or the tool set without `import`).
- MCP support for WS, SSE, Socket.IO and gRPC; an MCP cookie jar.
- GraphQL builder: declare variables automatically, keep comments, support aliases and fragments in the tree; save the schema file path in the request.
- Legacy `subscriptions-transport-ws` support, if users ask for it.
