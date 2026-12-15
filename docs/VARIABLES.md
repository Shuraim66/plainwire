# Variables, environments and path params

## Where values come from

`{{name}}` is resolved from the first source that defines it:

1. Captured values from earlier responses (memory only, this session)
2. `.env.<active environment>` at the workspace root (secrets for one environment)
3. `plainwire/environments.json`, the active environment (plain values, committed)
4. `.env` at the workspace root (secrets shared by every environment)

The active environment is kept in VS Code workspace state, not in a file.

## Environments view

The Plainwire sidebar has an **Environments** view under Requests:

- Each environment, with the active one marked `active`. The inline check sets it active.
- Under each environment: its variables from `.env.<env>` and `environments.json`. Under **Shared (.env)**: the `.env` variables. A variable hidden by an earlier source is marked "(overridden)".
- Plain values show a short preview. Secret values (anything from a `.env` file, or a name that looks secret like `TOKEN`, `PASSWORD`, `API_KEY`) are never shown.
- Title bar: **Create Environment**, **Add Variable**, **Edit environments.json**.
- On an environment: **Add Variable**, **Set as Active**, **Delete Environment** (its `.env.<env>` file is left alone).
- On a variable: **Edit Value** (click), **Move (Secret / Plain)** (moves it between `environments.json` and a `.env` file), **Delete**.

**Add Variable** asks for the environment (if none is active), the name, where to store it, and the value:

| Choice | File | Use for |
| --- | --- | --- |
| Plain value | `environments.json` | base URLs, IDs, anything safe to commit |
| Secret for this environment | `.env.<env>` | tokens, passwords, API keys for one environment |
| Shared secret | `.env` | secrets used by every environment |

Secret-looking names put the secret choices first and hide the value while typing. Writing a `.env` file offers to add `.env` and `.env.*` to `.gitignore` when they are not ignored yet. `.env` files are edited line by line: comments, order and other variables stay as they are, and an import hint line like `# BEARER_AUTH=` is filled in place.

## Unresolved variables

The line under the URL lists unresolved variables as links. Clicking one (or Ctrl/Cmd+click on it in the URL) opens Add Variable with the name filled in. The Send prompt for unresolved variables has an **Add Variable...** button that walks through each missing one.

Editors refresh the list when `.env`, `.env.<name>` or `environments.json` is created, changed, deleted or saved, when the environment changes, and after every send.

## Path params

Path params are the `{{names}}` in the URL path: after `scheme://host` or a leading `{{baseUrl}}`, before `?` and `#`. OpenAPI and Swagger imports write path parameters without an example as `{{name}}`, so `/users/{id}` becomes `{{baseUrl}}/users/{{id}}`.

The Params tab shows them under **Path params**. Model:

- A value typed there is stored **in the request file**, as `"pathParams": [{ "name": "id", "value": "42" }]`, and used **only in that request's URL**. Different requests can use different ids without touching the environment.
- An empty value means "use the environment": `{{id}}` then resolves from the sources above like any variable. Use this for secrets (for example a token in the path), so they stay in `.env`.
- A value can itself use variables (`{{userId}}`).
- Values are inserted as typed (not URL-encoded), like other variables.

The Go CLI reads `pathParams` and resolves them the same way (shared golden cases in `test/fixtures/parity/pathparams.json`).

## Relative servers on import

When an OpenAPI or Swagger import has a relative server (for example swaggo's `basePath: /api/v1` with no `host`), Plainwire asks for the server origin (default `http://localhost:8080`) and stores `origin + /api/v1` as the environment's `baseUrl`. Pressing Esc keeps the relative value; fix it later in the Environments view.

## Dynamic variables

Evaluated fresh for every occurrence, on every send (extension, collection runner, load test and CLI):

| Variable | Value |
| --- | --- |
| `{{$uuid}}` | a random UUID (v4) |
| `{{$guid}}` | same as `$uuid` (Postman name) |
| `{{$timestamp}}` | Unix time in seconds |
| `{{$randomInt}}` | an integer from 0 to 1000 |
| `{{$vu}}` | load test: the VU number (1-based); otherwise 1 |
| `{{$iteration}}` | load test: the iteration of that VU (1-based); otherwise 1 |

They work in the URL, headers, body and auth, anywhere `{{variables}}` resolve. An environment or `.env` variable with the same name wins. An unknown `{{$name}}` is an unresolved variable: the send is blocked, as for any other unresolved variable. Copy as cURL and code snippets keep `{{$uuid}}` as text, like every other variable.
