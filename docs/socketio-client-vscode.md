---
title: "Socket.IO client for VS Code: Plainwire"
description: "Test Socket.IO servers from VS Code with Plainwire: connect to a namespace, emit events with JSON or text, watch incoming events live. Also WebSocket and SSE. Free, no login."
permalink: /socketio-client-vscode/
---

# A Socket.IO client inside VS Code

Plainwire connects to Socket.IO servers from the editor, alongside plain WebSocket and Server-Sent Events.

![Live message timeline of a streaming connection with a frame shown as hexdump](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/04-websocket-stream.png)

*Shown: the WebSocket timeline. Socket.IO requests use the same streaming panel.*

## Features

- Connect to any **namespace** (the URL path), custom Engine.IO `path`, handshake query and headers, bearer or other auth.
- **Emit** an event with a JSON or text argument; watch incoming events live.
- Saved as a plain JSON file (`"protocol": "socketio"`) in your repo.
- Same host-confirmation safety gate as HTTP before connecting; secrets masked.
- AI agents can open Socket.IO streams through the MCP server.

Format reference: [SOCKETIO.md](SOCKETIO.md).

## Limits

- Editor only: the CLI and collection runner report Socket.IO requests as SKIPPED.
- Assertions and captures do not apply to Socket.IO requests.

## Install

- [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=shuraim.plainwire) (VS Code)
- [Open VSX](https://open-vsx.org/extension/shuraim/plainwire) (VSCodium, Cursor and other Open VSX editors)
- [GitHub](https://github.com/Shuraim66/plainwire) (source, MIT license, releases, CLI)

Or in VS Code: Extensions view, search for **Plainwire**, Install.
