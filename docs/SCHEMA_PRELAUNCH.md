# Request format v1 additions (pre-launch): OAuth2 client credentials + declarative assertions

Both additions are **additive**; `version` stays `1`. A file that uses them is refused (FormatError, never silently
sent unauthenticated) by older builds because `auth.type` / assertion fields are validated strictly.
This document is the contract for the extension (TypeScript) and the CLI (Go). Parity goldens live in
`test/fixtures/parity/` and are loaded by BOTH test suites.

## 1. `auth.type = "oauth2"`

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

Serialization key order exactly as above. `scope`, `audience` omitted when empty; `extraParams` omitted when empty;
`clientAuth` always written (default `"basic"`). `grant` defaults to `client_credentials` when omitted and must be `client_credentials` (anything else: FormatError
`unsupported oauth2 grant "<g>"`). `clientAuth` must be `basic` or `body` (else FormatError).

Token request (pure builder, golden-tested in `parity/oauth2-token.json`):
- All string fields go through `{{var}}` substitution with the same var maps as the request. Any unresolved var in
  `tokenUrl`, `clientId`, `clientSecret`, `scope`, `audience`, extra params counts as unresolved for the request:
  nothing is sent (token or request).
- `POST tokenUrl`, headers in order: `Content-Type: application/x-www-form-urlencoded`, `Accept: application/json`,
  then for `basic`: `Authorization: Basic base64(clientId + ":" + clientSecret)` (raw, not form-encoded; same as
  Postman/Thunder).
- Body: `application/x-www-form-urlencoded` (URLSearchParams encoding: space `+`), fields in order:
  `grant_type=client_credentials`, then for `body`: `client_id`, `client_secret`; then `scope` (if non-empty),
  `audience` (if non-empty), then enabled `extraParams` in order.
- Redirects from the token endpoint are NOT followed (3xx = failure). Same scheme allowlist / TLS rules / size cap.
- Response must be 2xx JSON with string `access_token`. `expires_in` (number or numeric string) optional.
  Failure message: `oauth2 token request failed: HTTP <status>` plus `(<error>)` if the JSON has a string `error`
  field matching `^[A-Za-z0-9_.-]{1,64}$`. Never include the response body, client secret or token.
- Applied header: `Authorization: Bearer <access_token>` (replaces any user Authorization header, same as bearer).
- Cache: memory only, keyed by SHA-256 of resolved (tokenUrl, clientId, clientSecret, scope, audience, clientAuth,
  extraParams). Extension: per VS Code session (cleared on reload; command "Plainwire: Clear OAuth2 Tokens").
  CLI: per run. Expiry = now + expires_in - 30 s (no expires_in: valid until a 401). Never written to disk, never logged.
- On a 401 response to the real request when the token came from cache or was fetched: drop the cached token, fetch
  a new one, retry the request once. Never more than one retry.
- Masking: resolved `clientSecret` and every `access_token` are registered as secrets with the redactor; output,
  reports, errors, history must not contain them (tests assert absence).
- Host gate: the token endpoint origin is checked by the extension's first-send host confirmation together with the
  request origin; CLI `--allow-host` pinning applies to the token host too (blocked = not sent).

Importer scrubbing: a literal `clientSecret` becomes `{{<PREFIX>_CLIENT_SECRET}}` stored in `.env`, like bearer tokens.

## 2. `expect` additions

```json
"expect": {
  "status": 200,
  "maxTimeMs": 800,
  "assertions": [
    { "source": "json", "path": "$.data[0].id", "op": "equals", "value": 42 },
    { "source": "json", "path": "$.items", "op": "type", "value": "array" },
    { "source": "json", "path": "$.name", "op": "contains", "value": "ann" },
    { "source": "json", "path": "$.meta.next", "op": "exists" },
    { "source": "header", "name": "content-type", "op": "contains", "value": "json" },
    { "source": "body", "op": "contains", "value": "ok" }
  ]
}
```

Key order: `status`, `maxTimeMs`, `assertions`; each assertion: `source`, `path`|`name`, `op`, `value`. Omit empty.

| source | key | ops |
| --- | --- | --- |
| `json` | `path` | `equals`, `notEquals`, `contains`, `exists`, `notExists`, `type` |
| `header` | `name` (case-insensitive) | `equals`, `contains`, `exists`, `notExists` |
| `body` | - | `contains`, `notContains` |

Validation (FormatError on violation): unknown source/op, missing path/name, `value` required except for
`exists`/`notExists` (and must be absent... ignored if present), header/body values must be strings, `type` value in
`string number boolean null object array`, `maxTimeMs` positive integer, path syntax invalid.

Path syntax (subset of JSONPath): `$` then any of `.ident` (`[A-Za-z_$][A-Za-z0-9_$-]*`), `[n]` (non-negative int),
`["key"]` (JSON string literal). No wildcards/filters.

Evaluation:
- If the response has a transport error: every assertion fails with received `no response`.
- String `value`s (top-level only) are `{{var}}`-substituted; an unresolved var fails that assertion with received
  `unresolved variable`.
- json: body parsed as JSON (failure: received `invalid JSON body`). Missing path: received `missing`.
  `equals`/`notEquals`: deep JSON equality (numbers numeric). `contains`: string -> substring; array -> some element
  deep-equals; other -> fail. `type`: JSON type name (`null` for null, `array` for arrays).
- header: values for the name joined with `, `. Missing: received `missing`.
- body: substring on the decoded body text; received is `body (<n> bytes)`.
- time: `timeMs <= maxTimeMs`.

Result per check `{ label, passed, expected, received }`:
- label: `json <path> <op>`, `header <name lowercased> <op>`, `body <op>`, `time maxTimeMs`.
- expected: equals/notEquals/contains/notContains: compact JSON of value (`42`, `"ann"`); exists: `exists`;
  notExists: `absent`; type: the type name; time: `<= 800 ms`.
- received: compact JSON of the actual value (strings JSON-quoted), truncated to 120 chars + `...`; `missing`;
  type op: the actual type name; time: `<n> ms`; exists/notExists found: `present`.
- Masking: if the header name, or the last json path segment, matches
  `/authorization|cookie|token|secret|password|passwd|api[-_]?key|session/i`, received (and expected, if passed or not)
  is `<masked>`. Then the redactor runs over all strings.
- Passed overall = status check AND all assertions AND time. `expected` column of the run row stays the status
  expectation; failing checks appear in the message as `<label>: expected <e>, received <r>` joined by `; `.

Reporters: JSON gets `"assertions": [{label, passed, expected, received}]` per result (omitted when none);
JUnit `<failure message>` lists failing checks.

## 3. File uploads (launch polish 3, additive)

- `body.form[i].type`: `"text"` (default, omitted) or `"file"`. File fields only in `form-data`; `value` is the path
  (relative to the workspace root / CLI `--root`, `{{vars}}` substituted). Optional `contentType`, `fileName`.
- `body.type = "binary"` with `body.file` (same path rules). Default Content-Type `application/octet-stream`.
- Files are read at send time; real path outside root refused unless explicitly allowed (extension modal, CLI
  `--allow-files-outside-root`). Unreadable file: request not sent, reason without contents. GET/HEAD never read.
- Content-Type guess table shared by `src/http/files.ts` and `cli/internal/build/files.go`.

## 4. `settings` (launch polish 3, additive)

`{ verifySsl?: boolean, followRedirects?: boolean, maxRedirects?: 0..50, timeoutMs?: 1..3600000 }`. Written only
when non-default (`verifySsl`/`followRedirects` only as `false`, `maxRedirects` not when 10). Invalid values are a
FormatError in both implementations. `verifySsl: false` attaches a warning to every result (`warning` in JSON,
`system-err` in JUnit); CLI `--strict-tls` ignores it. OAuth2 token requests always verify TLS.
