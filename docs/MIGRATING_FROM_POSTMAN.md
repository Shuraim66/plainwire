# Migrating from Postman

Last reviewed: 2026-12-15. Postman menu names below are as described in Postman's public docs and may differ slightly between Postman versions. Everything on the Plainwire side is described from this repository's code and tests.

Plainwire only **reads** the files you export. Nothing in your Postman workspace is changed.

## 1. Export from Postman

- **Collections:** in the sidebar, open the collection's `...` menu, choose **Export**, and pick **Collection v2.1** (v2.0 also works; v1 is refused with a message to re-export).
- **Environments:** open **Environments**, use the environment's `...` menu and choose **Export**. Repeat for each environment.
- Postman can also export all workspace data at once (account settings, data export); the collection and environment JSON files inside that archive can be imported the same way.

Keep the exported files out of your repository: they may contain secrets.

## 2. Import

1. Open the repository the requests belong to.
2. Run **Plainwire: Import Postman Collection / Environment** (or **Plainwire: Import...**, `Ctrl+Alt+I` / `Cmd+Alt+I`) and select the collection and environment files together.
3. Read the **Import preview**: the exact files to be written, renames for clashes, the `.env` files and variable *names* secrets will move to, variables to fill in, warnings and skipped items. Nothing is written until you press **Import**.
4. The final report is in the **Plainwire** output channel. Delete the exported JSON files afterwards.

## 3. Environments, collection variables and secrets

- Each environment file becomes an entry in `plainwire/environments.json`. Collection variables become an environment too.
- Values Postman marks as **secret**, and values whose names look secret (`token`, `secret`, `password`, `apiKey`...), go to `.env.<environment>` instead of `environments.json`.
- Literal bearer tokens, basic passwords, API keys and `Authorization` / `X-API-Key` / `Cookie` header values in requests are replaced with `{{VARIABLE}}` placeholders; the values are appended to `.env` (existing keys are never changed). Digest, AWS Signature v4 and OAuth2 client credential secrets are moved to `.env` as well.
- Add `.env` and `.env.*` to `.gitignore` before committing. Switch environments with **Plainwire: Switch Environment**.

## 4. What converts

Nested folders; URLs (string or object form) with query params and `:path` variables; headers; raw, urlencoded, form-data and GraphQL bodies; `noauth` / basic / bearer auth with collection and folder inheritance; API key auth (as a header or query param); Digest and AWS Signature v4 auth; OAuth2 client credentials; and simple `pm.test` / `pm.expect` checks on status, headers, response time, body text and JSON fields, turned into declarative assertions. Scripts are pattern-matched as text and never run; a script with control flow is not partially converted.

## 5. What warns (and is not converted)

Listed per request in the preview and the report:

- pre-request scripts and folder / collection scripts (Plainwire has no scripting; use **captures** to pass values between requests, see [CAPTURE.md](CAPTURE.md));
- test statements outside the recognised patterns;
- OAuth2 grants other than client credentials (re-create them in the Auth tab; authorization code + PKCE is supported), NTLM, Hawk and other auth types;
- file uploads (re-pick the file in the editor) and saved example responses (for mocks, add a mock response per request in the Settings tab, see [MOCK.md](MOCK.md)).

Items whose URL starts with `ws://` / `wss://` become WebSocket requests and body-less GETs with `Accept: text/event-stream` become SSE requests; each mapping is reported.

## 6. Replace Newman in CI

The Go CLI runs the same request files, with no Node.js or account needed:

```sh
cd cli && go build -o plainwire ./cmd/plainwire      # or download a release binary once published
plainwire run plainwire/ --env ci --var-from-env API_TOKEN \
  --allow-host https://staging.example.com \
  --reporter junit --output reports/plainwire.xml
```

| Newman | Plainwire CLI |
| --- | --- |
| `newman run collection.json -e env.json` | `plainwire run plainwire/<collection> --env <name>` |
| `--env-var key=value` | `--var key=value`, or `--var-from-env NAME` for secrets |
| `-d data.csv`, `-n 5` | `--data data.csv`, `--iterations 5` |
| `-r junit` | `--reporter junit --output file.xml` (also `json`, `html`, `table`) |
| `--insecure` | per-request `settings.verifySsl: false` (loudly reported); `--strict-tls` forces verification on |

Differences to know: the process environment is never read implicitly; `--allow-host` pins the hosts a run may call; scripts are not run. Exit code `0` all passed, `1` a request failed, `2` usage or configuration error.
