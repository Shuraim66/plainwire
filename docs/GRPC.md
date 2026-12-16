# gRPC (phase 1)

## File format (request format v1, additive)

```json
{
  "kind": "request",
  "version": 1,
  "protocol": "grpc",
  "name": "Say hello",
  "method": "GET",
  "url": "grpcs://api.example.com:443",
  "grpc": {
    "service": "helloworld.Greeter",
    "method": "SayHello",
    "protoFiles": ["protos/helloworld.proto"],
    "importPaths": ["protos"]
  },
  "headers": [{ "name": "x-tenant", "value": "{{TENANT}}" }],
  "body": { "type": "json", "content": "{ \"name\": \"Ann\" }" },
  "auth": { "type": "bearer", "token": "{{API_TOKEN}}" },
  "settings": { "timeoutMs": 10000 }
}
```

- `url`: `grpc://host:port` (plaintext) or `grpcs://host:port` (TLS). The default ports are 80 and 443. A URL with a path, query or user info is rejected.
- `grpc.service` / `grpc.method`: names matching `^[A-Za-z_][A-Za-z0-9_.]*$`. They may be empty in a draft.
- `grpc.protoFiles` / `grpc.importPaths`: workspace-relative paths. Absolute paths, drive letters and `..` segments are rejected. With no proto files, the schema comes from **server reflection** (`grpc.reflection.v1`, then `v1alpha`).
- `body`: `json` (the request message, in proto3 JSON) or `none` (an empty message). `method` is ignored (written as `GET`). `params` are not used.
- `headers` become metadata. Names are lowercased. `-bin` values are base64. Reserved names (`grpc-*`, `content-type`, `te`, `host`, `connection`, ...) are skipped with a warning.
- `auth`: basic, bearer and OAuth2 client credentials become `authorization` metadata, exactly as for WebSocket.
- `settings.timeoutMs` is the call deadline. `settings.verifySsl: false` turns TLS verification off for `grpcs://` (loudly warned).
- Error messages are identical in the extension and the CLI (`test/fixtures/parity/protocol.json`).

## Behaviour (extension)

- **Invoke** goes through the same host gate as HTTP. `grpc://h` and `grpcs://h` are their own origins, separate from `https://h`. Unresolved variables are checked, and secrets are registered with the redactor before anything is shown.
- **Calls:** unary, server streaming, client streaming and bidirectional streaming. For client and bidi streaming, Invoke opens the call and sends the Message tab content as the first message. While the call is open, **Send** (or Ctrl+Enter) sends the current Message content as the next message, and **End stream** half-closes the request stream so the server can finish. Cancel aborts the call.
- **Timeline:**
  - the request message;
  - response headers (metadata; sensitive names masked);
  - every response message (proto3 JSON: int64 as strings, enums by name, defaults included);
  - the final status (`status OK (0)`, or the name and code plus details), and trailers.
- **Validation:** before the call, fields the message type does not have, invalid enum names and protobufjs verify errors are shown as warnings. They do not block the call: protobufjs ignores unknown fields when encoding.
- **Load methods** (gRPC tab) lists the services and methods from the proto files or from reflection, with their kind. Reflection is gated by the host gate first.
- **Limits:** messages up to 16 MB in each direction; retries off.

## CLI

`plainwire run` validates gRPC request files and reports them as **SKIPPED** (table, JSON, JUnit, method `GRPC`). It never connects. Run Collection in the extension does the same.

## Libraries

| Library | License | Use |
| --- | --- | --- |
| @grpc/grpc-js 1.14.7 | Apache-2.0 | HTTP/2 transport, `Client.makeUnaryRequest` / `makeServerStreamRequest`, credentials, metadata, deadlines |
| protobufjs 8.8.1 | BSD-3-Clause | `.proto` parsing (imports, well-known types) and dynamic encode/decode |
| grpc-js-reflection-client 1.4.3 | MIT | Server reflection client (v1 / v1alpha), returns a protobufjs Root |
| @grpc/proto-loader 0.8.1 | Apache-2.0 | Required by the reflection client |
| google-protobuf 4.0.3, lodash 4.18.1, long, @js-sdsl/ordered-map, lodash.camelcase | BSD-3/Apache-2.0, MIT, Apache-2.0, MIT, MIT | transitive |
| @grpc/reflection 1.0.4 (dev only) | Apache-2.0 | reflection server in tests |

No gRPC wire protocol or protobuf encoding is written by hand.
