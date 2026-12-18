---
title: "API testing with MCP: let Claude Code, Cursor or Codex run your requests (Plainwire)"
description: "Plainwire's MCP server lets AI agents list and run the API requests in your repo, and drive WebSocket, SSE, Socket.IO and gRPC streams, with a host allow-list and secret masking."
permalink: /mcp-api-testing/
---

# API testing with MCP

Plainwire ships an MCP server so AI coding agents can run the same API requests you keep in your repo, instead of improvising curl commands.

![Set up MCP picker listing Claude Code, Cursor, VS Code and Codex](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/06-mcp-setup.png)

## Setup

Click **Set up MCP** (plug button on the Requests view toolbar) and pick **Claude Code** (`.mcp.json`), **Cursor** (`.cursor/mcp.json`), **VS Code** (`.vscode/mcp.json`) or **Codex** (`.codex/config.toml`). Existing servers in those files are kept.

Without VS Code, the Go CLI runs the same server on stdio:

```
plainwire mcp --workspace . [--env dev] [--allow-host https://api.example.com]
```

## What agents can do

- List and run saved requests, with environments, assertions and captures.
- Open WebSocket, SSE, Socket.IO and gRPC streams (send, read, close) through the extension's server.

## Safety

- Only loopback hosts are contacted, plus origins you list in `.plainwire/mcp.json` `allowedHosts`. Every hop (redirects, OAuth2 token URLs) is checked, and no tool can change the list.
- Secrets (`.env` values, auth tokens, credentials, JWTs and token-named fields in responses) are masked in every result.

## Limits

- The CLI server has no stream tools and no `import`, and does not run pre/post scripts.
- An agent still decides what to send; keep the allow-list tight.

## Install

- [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=shuraim.plainwire) (VS Code)
- [Open VSX](https://open-vsx.org/extension/shuraim/plainwire) (VSCodium, Cursor and other Open VSX editors)
- [GitHub](https://github.com/Shuraim66/plainwire) (source, MIT license, releases, CLI)

Or in VS Code: Extensions view, search for **Plainwire**, Install.
