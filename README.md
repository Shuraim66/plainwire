# Local API Client - No Account, Git-Native

A REST client for VS Code that keeps your requests as **plain JSON files in your repo**.
No account. No sign-in. No telemetry. Works fully offline. Free core, forever - file storage will never be paywalled.

- Requests live in `api/` in your workspace: one readable JSON file per request, folders are collections.
- Diff them, review them in pull requests, commit them next to the code they test.
- A real GUI editor (method, URL, params, headers, body, auth) with a pretty-printed response view.
- Environments with `{{variables}}`, with secrets kept in `.env` files that stay out of git.
- **One-click import from Thunder Client** (local data or exports) **and Postman** (v2.1 collections and environments).
- Run a whole folder as a collection with pass/fail on status codes.

> Screenshots: _placeholder - add `media/screenshot-editor.png` and `media/screenshot-runner.png` before publishing._

## Getting started

1. Open a folder in VS Code.
2. Click the **Local API Client** icon in the activity bar.
3. Click **New Request** (or `Ctrl+Alt+N` / `Cmd+Alt+N`). A file like `api/get-users.json` is created and opened.
4. Enter a URL and press **Send** (`Ctrl+Enter` inside the editor, or `Ctrl+Alt+Enter` / `Cmd+Alt+Enter`).

Tip: type `POST Create user` as the request name to pre-select the method.

## Commands and keybindings

| Command | Keybinding |
| --- | --- |
| Local API: Send Request | `Ctrl+Alt+Enter` (`Cmd+Alt+Enter` on macOS) |
| Local API: New Request | `Ctrl+Alt+N` (`Cmd+Alt+N`) |
| Local API: Import... | `Ctrl+Alt+I` (`Cmd+Alt+I`) |
| Local API: Switch Environment | `Ctrl+Alt+E` (`Cmd+Alt+E`) |
| Local API: Run Collection | - |
| Local API: Import from Thunder Client | - |
| Local API: Import Postman Collection / Environment | - |
| Local API: Edit Environments File | - |

Right-click items in the tree to rename, delete, add folders, or run a folder.

## File format (version 1)

Everything lives under the folder set by `localApiClient.folder` (default `api/`).

```
api/
  environments.json          <- environments (no secrets)
  users/                     <- a collection (any folder)
    get-user.json            <- one request per file
    create-user.json
    admin/                   <- sub-folders nest
      delete-user.json
.env                         <- secrets, shared by all environments (gitignored)
.env.dev                     <- secrets for the "dev" environment (gitignored)
```

### Request file

```json
{
  "kind": "request",
  "version": 1,
  "name": "Create user",
  "method": "POST",
  "url": "{{baseUrl}}/users",
  "seq": 20,
  "params": [
    { "name": "notify", "value": "true" },
    { "name": "debug", "value": "1", "enabled": false }
  ],
  "headers": [
    { "name": "Accept", "value": "application/json" }
  ],
  "body": {
    "type": "json",
    "content": "{\n  \"name\": \"Ada\"\n}"
  },
  "auth": { "type": "bearer", "token": "{{API_TOKEN}}" },
  "expect": { "status": 201 },
  "docs": "Creates a user."
}
```

| Field | Required | Notes |
| --- | --- | --- |
| `kind` | yes | Always `"request"`. JSON files without it are ignored, so other JSON in `api/` is safe. |
| `version` | yes | Format version, currently `1`. Newer versions are refused rather than misread. |
| `name` | yes | Display name. The file name is a slug of it. |
| `method` | yes | `GET`, `POST`, `PUT`, `PATCH`, `DELETE`, `HEAD`, `OPTIONS`. |
| `url` | yes | May contain `{{variables}}`. Query params go in `params`. |
| `seq` | no | Sort order inside the folder (lower first). Ties sort by name. |
| `params`, `headers` | yes | Lists of `{ name, value, enabled? }`. `enabled` defaults to `true`. |
| `body.type` | yes | `none`, `json`, `text`, `xml`, `form-urlencoded`, `form-data`, `graphql`. |
| `body.content` | no | Raw text for json/text/xml; the query for graphql. |
| `body.variables` | no | GraphQL variables as JSON text. |
| `body.form` | no | Fields for the two form types. |
| `auth` | yes | `{ "type": "none" }`, `{ "type": "basic", "username", "password" }`, or `{ "type": "bearer", "token", "prefix"? }`. |
| `expect.status` | no | Used by the collection runner. Without it, any 2xx passes. |
| `docs` | no | Notes. |

Files are written with 2-space indentation, a trailing newline and a fixed key order, so diffs stay small.

### Environments

`api/environments.json`:

```json
{
  "kind": "environments",
  "version": 1,
  "environments": {
    "dev":  { "baseUrl": "http://localhost:3000" },
    "prod": { "baseUrl": "https://api.example.com" }
  }
}
```

The active environment is chosen with **Switch Environment** (status bar or `Ctrl+Alt+E`). It is stored in VS Code's workspace state, not in a file, so switching never creates a git diff.

`{{name}}` is resolved in the URL, params, headers, body and auth fields, in this order:

1. `.env.<active environment>` at the workspace root
2. `environments.json` -> active environment
3. `.env` at the workspace root

Unresolved variables are left as-is and shown as a warning above the editor.

**Secrets belong in `.env` files, never in `api/`.** Add `.env*` to your `.gitignore`.

## Importing

The importer only **reads** the source. It never modifies or deletes Thunder Client or Postman data, and never overwrites existing files in your workspace (a second import of the same collection lands in `name-2/`). A summary with counts, plus everything that was skipped, is written to the **Local API Client** output channel.

Secret handling during import:

- Literal bearer tokens, basic-auth passwords and values of headers like `Authorization`, `X-API-Key` and `Cookie` are replaced with `{{VARIABLE}}` placeholders. The values are appended to `.env` (existing keys are never changed).
- Environment variables that look secret (`token`, `secret`, `password`, `apiKey`...) or are marked secret by Postman go to `.env.<environment>` instead of `environments.json`.

### From Thunder Client

Run **Local API: Import from Thunder Client**. It looks for Thunder Client data automatically:

- the extension's global storage for VS Code, VS Code Insiders, VSCodium, Cursor and Windsurf (`.../User/globalStorage/rangav.vscode-thunder-client`)
- `thunder-tests/` in your open workspace folders (the "save to workspace" option)
- the `thunder-client.customLocation` setting, if set

You can also pick an exported collection/environment JSON file or a data folder by hand.

Supported Thunder Client storage layouts:

| Layout | Files |
| --- | --- |
| Exports | exported collection and environment JSON files (`"client": "Thunder Client"`) |
| Legacy | `thunderCollection.json`, `thunderclient.json`, `thunderEnvironment.json` |
| Split files (v3) | `collections/tc_col_*.json`, `environments/tc_env_*.json` |
| Folder tree (v4) | `collections/<collection>/_info.json`, sub-folders, one JSON per request |

Converted: folders (nested), request order, method, URL, query and path params, headers (including disabled ones), JSON/text/XML/form/GraphQL bodies, none/basic/bearer auth including **inherited** folder and collection auth, collection/folder headers, "status code equals" tests, and request notes.

Not converted yet (reported in the output): OAuth2/AWS/NTLM/other auth types, file fields in form-data, binary bodies, pre/post-request scripts, tests other than status code equals, and environment variables Thunder Client stored **encrypted** (their names are listed so you can add values to `.env.<environment>`).

### From Postman

Run **Local API: Import Postman Collection / Environment** and select a collection exported as **v2.1** (v2.0 also works) and/or environment files.

Converted: nested folders, URL (string or object form) with query params and `:path` variables, headers, raw/urlencoded/form-data/GraphQL bodies, `noauth`/basic/bearer auth with collection and folder inheritance, API key auth (as a header or query param), `pm.response.to.have.status(...)` tests as expected status, collection variables (as an environment) and environment files (secret-typed values go to `.env.<environment>`).

Not converted yet: scripts (other than recognising a status check), OAuth/Digest/AWS and other auth types, file uploads, Postman v1 collections.

## Collection runner

Click the run icon on a folder (or **Local API: Run Collection**). Requests run one after another in tree order using the active environment. A request passes when the status equals its expected status (set in the editor's **Settings** tab), or is any 2xx when none is set. Results appear in a panel. Close the panel to stop the run.

## Privacy

- No account, no sign-in, no license server.
- No telemetry or analytics of any kind.
- No network traffic except the requests you send.
- Response history is kept **in memory only** (last 20 per editor, configurable) and is gone when you close the editor.
- Works offline. Your data is the files in your repo.

## Settings

| Setting | Default | Description |
| --- | --- | --- |
| `localApiClient.folder` | `api` | Workspace-relative folder holding request files. |
| `localApiClient.timeoutMs` | `30000` | Request timeout in milliseconds. |
| `localApiClient.historySize` | `20` | Responses kept in memory per editor. |

## Development

```
npm install
npm run compile     # esbuild bundle -> dist/extension.js
npm test            # vitest unit tests
npm run lint
npx vsce package    # use Node 20 LTS for packaging
```

## License

MIT. Thunder Client and Postman are trademarks of their respective owners. This project is not affiliated with or endorsed by them; the importers read their documented/observed file formats for interoperability only.
