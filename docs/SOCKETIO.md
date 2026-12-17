# Socket.IO requests

Status: post-launch 4. Editor only; the CLI and Run Collection report these requests as SKIPPED and never connect.

## File format

```json
{
  "kind": "request",
  "version": 1,
  "protocol": "socketio",
  "name": "Chat",
  "method": "GET",
  "url": "{{base}}/chat?room=lobby",
  "socketio": { "path": "/socket.io", "event": "chat message" },
  "headers": [{ "name": "X-Client", "value": "plainwire" }],
  "body": { "type": "json", "content": "{\"text\": \"hello\"}" },
  "auth": { "type": "bearer", "token": "{{token}}" }
}
```

- `url`: `http://`, `https://`, `ws://` or `wss://`. `ws`/`wss` mean the same as `http`/`https`. The path is the **namespace** (`/` when empty). The query string is sent in the handshake.
- `socketio` (optional, only with `"protocol": "socketio"`):
  - `path`: the Engine.IO path on the server. It must start with `/`. The default is `/socket.io`.
  - `event`: the event name that **Emit** uses. 1-200 characters, one line, default `message`. The client reserves these names, so they are rejected: `connect`, `connect_error`, `disconnect`, `disconnecting`, `newListener`, `removeListener`.
- `body`: the emit draft. It must be `none`, `text` or `json`:
  - `json` emits one argument, the parsed value. An empty draft emits no argument.
  - `text` emits the text as one string argument.
- `method` is always saved as `GET`. Assertions and captures do not apply.

The TS and Go parsers give the same validation messages (test/fixtures/parity/protocol.json).

## Behaviour

- Uses the WebSocket transport only: no HTTP long-polling and no transport upgrade. Automatic reconnection is off, so press Connect to reconnect.
- Headers and auth (basic, bearer, OAuth2 client credentials) go on the WebSocket handshake.
- The Settings timeout is the connect timeout. Verify TLS is on by default. Turning it off is saved in the file and warned about in the editor and the timeline.
- Every event from the server appears in the timeline with its name and arguments as JSON. Binary arguments are shown as `[binary N bytes]`. Large payloads are truncated for display, and incoming messages are capped at 16 MB.
- Emitted events appear as sent entries with their name.
- `{{VARS}}` in the event name and draft are substituted on Emit. Unresolved variables block the emit. The timeline shows what you typed, with the values of secret-named variables masked. Received events are shown as received (your own panel only; MCP results stay masked).
- Host confirmation applies to the literal URL origin. `ws://h` and `http://h` are different origins, as for plain WebSocket requests.
- Server middleware errors (`next(new Error(...))`), a wrong path or an unreachable host show as `Socket.IO connect failed: ...`.

## Not yet

- Acknowledgement callbacks (emit with ack).
- The Socket.IO `auth` handshake payload. Use headers instead.
- Multiple arguments per emit, binary emits, long-polling fallback, and CLI execution.
