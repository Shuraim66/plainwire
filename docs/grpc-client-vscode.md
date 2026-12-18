---
title: "gRPC client for VS Code: Plainwire (reflection, streaming, mTLS)"
description: "Call gRPC services from VS Code with Plainwire: unary, server, client and bidirectional streaming, proto files or server reflection, mTLS, Copy as grpcurl. Free, no login."
permalink: /grpc-client-vscode/
---

# A gRPC client inside VS Code

Plainwire calls gRPC services from the editor, saved as plain JSON files in your repo next to your `.proto` files.

![gRPC bidirectional streaming call with Send, End stream and Cancel](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/05-grpc-bidi.png)

## Features

- **All four call types**: unary, server streaming, client streaming and bidirectional streaming, with Send, End stream and Cancel.
- **Schema from proto files or server reflection** (`grpc.reflection.v1`, then `v1alpha`).
- **Messages as proto3 JSON**, metadata from headers (`-bin` values as base64).
- **TLS and mTLS** client certificates, compression, health check.
- **Copy as grpcurl** to reproduce a call in the terminal.
- **MCP**: AI agents can open and drive gRPC streams through Plainwire's MCP server.

Format reference: [GRPC.md](GRPC.md).

## Limits

- gRPC runs in the VS Code extension only; the CLI and collection runner skip gRPC requests.
- No gRPC-Web.

## Install

- [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=shuraim.plainwire) (VS Code)
- [Open VSX](https://open-vsx.org/extension/shuraim/plainwire) (VSCodium, Cursor and other Open VSX editors)
- [GitHub](https://github.com/Shuraim66/plainwire) (source, MIT license, releases, CLI)

Or in VS Code: Extensions view, search for **Plainwire**, Install.
