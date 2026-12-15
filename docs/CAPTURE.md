# Variable capture (request format v1, additive)

A request file may contain a `capture` array. After a response is received, each entry stores one value from it in a variable that later requests use as `{{name}}`.

```json
"capture": [
  { "var": "authToken", "source": "json", "path": "$.access_token" },
  { "var": "userId", "source": "json", "path": "$.user.id" },
  { "var": "requestId", "source": "header", "name": "X-Request-Id" },
  { "var": "sid", "source": "header", "name": "X-Session", "secret": true },
  { "var": "lastStatus", "source": "status" }
]
```

Key order: `var`, `source`, `path` | `name`, `secret`. Omitted when empty. At most 50 entries.

## Fields

- `var`: `^[A-Za-z_][A-Za-z0-9_.-]{0,99}$`, not `__proto__` / `constructor` / `prototype`.
- `source`: `json` (restricted JSONPath, the same syntax as assertions), `header` (case-insensitive name; the first value), or `status`.
- `secret`: optional `true`. The value is also treated as secret when the variable name, the last JSON key or the header name matches `authorization|cookie|token|secret|password|passwd|api[-_]?key|session|credential|bearer|jwt` (case-insensitive).

## Semantics (extension and CLI, golden-tested by `test/fixtures/parity/captures.json`)

- Captures run after a response is received, whatever its status, before assertions are reported.
- Strings are stored as-is. Numbers, booleans, `null`, objects and arrays are stored as compact JSON (`42`, `true`, `null`, `{"k":1}`).
- Each capture adds a check to the result: `capture {{var}} from json $.path` (or `header <name>`, `status`). It is expected to be `a value`. Received is the value (masked for secrets, truncated to 120 UTF-16 units), or `missing`, `header missing`, `body is not JSON`, or `no response`.
- A capture that finds nothing fails the request. The variable keeps its earlier value, if it had one. Later requests that need it and have no value are blocked as unresolved, as before.
- Secret values are registered with the redactor before any output is produced. They are masked in URLs, headers, bodies, messages, reports (table, JSON, JUnit), history and variable tooltips.

## Storage and precedence

- Memory only, never written to any file.
  - **Extension:** per environment, for the VS Code session. Shared by Send and Run Collection. **Plainwire: Captured Variables** lists the names with masked values and clears them.
  - **CLI:** per `plainwire run`.
- Captured values are resolved first, before `.env.<environment>`, `environments.json` and `.env`.

## Host safety

A captured value can end up in a later request's host. In the extension, Run Collection re-checks host trust before every request with the current variables. A host that was not confirmed at the start of the run is prompted for, and if the prompt is declined the request is not sent. In the CLI, `--allow-host` pinning is checked per request against the resolved URL, as before.

WebSocket and SSE requests do not run captures (the runner skips them). Their connections do resolve captured variables.
