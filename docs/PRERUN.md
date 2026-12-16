# Pre-run requests

A request can run other saved requests first, for example a login request that captures a token. Set this up in the editor's **Pre-run** tab, or in the file:

```json
"preRun": {
  "clearCookies": true,
  "steps": [
    { "request": "auth/login.json", "condition": "varEmpty", "variable": "token" },
    { "request": "auth/refresh.json", "condition": "everyMins", "minutes": 50 }
  ]
}
```

`request` is a path relative to the requests folder. It cannot leave that folder, and symlinks are resolved before the check.

| condition | runs when |
| --- | --- |
| `always` (the default) | on every send |
| `once` | the first time only: once per VS Code session in the editor, once per run in the runner (this covers all iterations), once per tool call over MCP |
| `everyMins` + `minutes` | it has not run in the last N minutes (the same scope as `once`) |
| `varEquals` + `variable` + `value` | `{{variable}}` currently resolves to exactly `value` |
| `varEmpty` + `variable` | `{{variable}}` is unset or empty |

`clearCookies` empties the active environment's cookie jar before the steps run.

## Rules
- Steps run in order and use the same environment, cookie jar, OAuth2 token cache and captured-variable store as the main request, so their captures feed it.
- Host confirmation (in the editor and runner) and the MCP host gate also apply to pre-run requests. All steps are checked, including steps a condition may skip.
- If a step cannot be sent (an unresolved variable, a network error, a refused host, or a missing file), the main request is **not** sent. A non-2xx status or a failed assertion in a step does not stop the main request. It is reported in the summary.
- A pre-run request's own `preRun` is not followed. This rules out recursion and cycles.
- WebSocket, SSE, Socket.IO and gRPC requests cannot be pre-run steps.
- The Go CLI (`plainwire run` and `plainwire mcp`) does **not** run pre-run requests yet.
- The response bar (editor) and the result message (runner) show a one-line summary, for example `pre-run: cookies cleared; ran auth/login.json (200); skipped auth/refresh.json (ran less than 50 min ago)`.
