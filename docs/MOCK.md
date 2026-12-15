# Mock server

Post-launch 10. Extension command **Plainwire: Start Mock Server...**, stopped with **Plainwire: Stop Mock Server** or by clicking the `Mock :port` status bar item.

## Sources

### Request files

Each HTTP request in the chosen folder becomes a route:
- Method plus URL path. The scheme, host and a leading `{{baseUrl}}` are dropped.
- `{{var}}`, `:var` and `{var}` path segments match any value.

The response is the request's **Mock response**: Settings tab, stored in the file as an additive `mock` field.

```json
"mock": {
  "status": 200,
  "headers": [{ "name": "X-Total", "value": "2" }],
  "body": "{\"id\": 1, \"name\": \"Fido\"}",
  "delayMs": 150
}
```

- `status` 100 to 599 (default 200), `delayMs` 0 to 10000.
- `Content-Type` defaults to `application/json` when the body starts with `{` or `[` (else `text/plain`).
- A request without a mock response is served with its expected status (or 200) and an empty body. The output channel notes it.
- When two requests have the same method and path, the first wins and the other is reported.

### OpenAPI 3.0 / 3.1

Each operation becomes a route, and `{param}` segments match any value. The response comes from:
- the operation's response `example` / `examples` (first value);
- else the schema's `example` / `examples` / `default` / `enum`;
- else a sample generated from the schema (openapi-sampler, MIT, already used by the importer).

Header examples are sent too. The default response is the lowest 2xx. Send `Prefer: code=404` to get another documented status (Prism-style). Routes are also mounted under the first server's base path (for example `/v1/pets` for `https://api.example.com/v1`).

The spec is parsed and dereferenced exactly like the importer: YAML safe schema, internal `$ref`s only, never a network or file fetch.

## Matching

- Literal segments beat parameters (`/users/me` beats `/users/{id}`).
- HEAD is answered by a GET route without a body.
- A path served only for other methods returns 405 with `Allow`.
- No route returns 404 with a JSON list of the routes.

## Safety

- Listens on **127.0.0.1 only** (never on other interfaces). Port 4010 by default, or 0 for any free port. A busy port is reported clearly.
- Serves only the configured routes: no files, no proxying, nothing forwarded anywhere.
- Request bodies are read and discarded. Over 1 MB gets 413.
- CORS is answered only for loopback origins (`http://localhost:*`, `127.x.x.x`, `[::1]`), for local front-end development. Other origins get no CORS headers.
- The output channel logs method, path, status and route only. Request headers and bodies (which may hold tokens) are never logged.
- Responses carry `X-Plainwire-Mock: 1`.

## Not yet

- Response templating (echoing path parameters or request fields), and several examples per request file.
- Request validation against the OpenAPI schema.
- A CLI `plainwire mock` command.
- Auto-reload when files change (restart the server).
