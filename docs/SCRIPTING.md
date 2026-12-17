# Pre/post-request scripts

A request file can hold JavaScript in `"scripts": { "pre": "...", "post": "..." }` (Scripts tab in the editor).

## API (`pw.*`, a subset of Postman's `pm.*`)
- `pw.variables` / `pw.environment` / `pw.collectionVariables` / `pw.globals`: one store, with `get(name)`, `has(name)`, `set(name, value)`, `unset(name)` and `toObject()`. Reads see the merged variables: captured values, then the environment, then `.env`. Writes go to the session store, the same place as captures. They are kept in memory only and never written to environment files.
- `pw.request`: `method`, `url`, `headers.get/has/toObject`, `body`. It is read-only. A pre-request script changes the request by setting variables that the request uses as `{{name}}`.
- `pw.response` (post scripts only): `status` (the numeric code, e.g. `200`), `statusText` (the reason phrase, e.g. `"OK"`), `code` (same as `status`, kept as an alias), `responseTime`, `headers.get/has/toObject`, `text()`, `json()`, `to.have.status(n)` and `to.have.header(name)`.

  ```js
  pw.test('created', () => pw.expect(pw.response.status).to.equal(201));
  pw.test('reason', () => pw.expect(pw.response.statusText).to.equal('Created'));
  pw.test('same check', () => pw.response.to.have.status(201));
  ```

  A failing check says what it saw: `expected response status 500 to be 201`, or `expected 200 to equal "200" (one is a number and the other a string)`.
  Before this version `pw.response.status` was the reason phrase; scripts that compared it to `"OK"` should use `statusText`.
- `pw.test(name, fn)`, and `pw.expect(v)` with a chai-style subset: `equal/eql/deep.equal`, `include/contain`, `property`, `a/an`, `above/below/least/most`, `lengthOf`, `match`, `oneOf`, `ok/true/false/null/undefined/exist/empty` and `not`.
- `console.log` (also `info`, `warn`, `error`): up to 200 lines, redacted.

## Behaviour
- **A pre-request script error stops the send.** The error is shown and nothing is sent. This works the same way as an unresolved `{{variable}}`: sending a request built from half-set state could do the wrong thing on a real API.
- **A post-request script error becomes a failed `post-request script` check.** The response is still shown, and the run fails like any other failed check.
- Each `pw.test` result is a check in the Tests results and in runner reports.
- Timeout: 1 second per script. It stops both infinite loops and promise-job loops. Scripts are synchronous: there is no `setTimeout`, `fetch` or `await` on I/O.
- **Secrets:** values of secret-looking variables (token, password, key, secret and similar), plus anything a script sets under such a name, are masked in logs, test names and errors.
- **CLI:** the Go CLI has no script engine. Scripts are **not run**, and each affected result carries a warning that says so.

## Isolation (read this)
Scripts run in Node's `vm` module inside the extension host. **`vm` is not a security boundary.** Node says so itself, and a V8 bug could break it. The extension reduces the risk in these ways:
- No host object enters the script context. Input goes in as one JSON string and is parsed inside the context. Output comes out as one JSON string. Every `pw.*` function is created inside the context. This means `pw.constructor.constructor('return process')` returns nothing useful. Tests cover this.
- `eval`, `new Function` and WebAssembly are turned off (code generation is disabled), and `import()` is refused.
- No `require`, `process`, `module`, `Buffer`, `fetch` or timers.
- Built-in prototypes are frozen before user code runs.
- Known: a rejected promise that the script never handles is reported to the extension host's `unhandledRejection` log. It is harmless, but visible there.

Only run scripts from collections you trust, the same way you would treat any code in a repository.

## Postman import
- Test scripts made up only of simple assertions still become declarative `expect` checks.
- Every other pre-request or test script is converted from `pm.*` to `pw.*` and kept. Postman's `pm.response.status` is the reason phrase, so it becomes `pw.response.statusText`; `pm.response.code` stays `pw.response.code` (the number). Export to Postman maps them back (`pw.response.status` becomes `pm.response.code`).
- The import report lists, for each request, every API that is not supported: `pm.sendRequest`, `pm.cookies`, `pm.iterationData`, `pm.execution`/`postman.setNextRequest`, `require()`, the sandbox libraries (CryptoJS, lodash and so on), timers, and the legacy `tests[]`/`responseBody`. Code is never dropped. Those lines fail with a clear error if they are reached.
- Folder-level and collection-level scripts are not imported. The report says so.
