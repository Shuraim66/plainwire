# Thunder Client storage format - interoperability notes

Clean-room notes used to build the importer. Nothing below is copied code; these are
file names, directory layouts and JSON field names observed in the published extension
bundle, recorded so our importer can read users' own data. Our importer is an
independent implementation.

Source examined: `rangav.vscode-thunder-client` **v3.2.7** VSIX, downloaded from the public
Marketplace gallery endpoint on 2026-12-14 into a temp folder (not installed, not executed).
Bundle: `extension/dist/extension.js` (4.3 MB, minified webpack).

## Method

1. `rea analyze-javascript-application <extracted>/extension --source-path dist/extension.js
   --semantic-analysis structure-only` (REA 7.1.0 on Node 24.24.0). REA parsed the bundle
   inertly, recovered the webpack module graph and produced a 497 KB Evidence bundle. It hit a
   resource limit in member-mutation analysis ("more than 524288 alias states for one source"),
   so storage relationships were only partially recovered. REA confirmed the bundle structure but
   did not by itself yield the field-level schema.
2. Targeted static string inspection of the same bundle (grep and Python slicing around
   string constants) to read the storage constants and the loaders' field accesses.

## Data root

- Default: VS Code `globalStorageUri` for the extension, i.e.
  `<user-data>/User/globalStorage/rangav.vscode-thunder-client/`.
- "Save to workspace" setting (`thunder-client.saveToWorkspace`): `<workspace>/thunder-tests/`,
  or `<workspace>/<workspaceRelativePath>/thunder-tests/`.
- `thunder-client.customLocation` setting overrides the folder.

## Layouts observed (constants in the bundle)

| Constant | Meaning |
| --- | --- |
| `thunderclient.json` | legacy: array of all requests, each with `colId` |
| `thunderCollection.json` | legacy: array of collections (`_id`, `colName`, `folders[]`, `settings`) |
| `thunderEnvironment.json` | legacy: array of environments |
| `thunderLocalEnvironment.json`, `thunderActivity.json`, `thunderResponses.json` | local env, activity history, saved responses |
| `collections/`, prefix `tc_col` | v3: one file per collection, requests inline in `requests[]` |
| `environments/`, prefix `tc_env` | v3/v4: one file per environment |
| `_info.json` | v4: collection or folder metadata inside `collections/<name>/` |
| `_db-backup`, `_db-backupv3` | backups written by Thunder Client's own migrations |

Migration messages in the bundle ("Database successfully upgraded to v4", "already in v3
format") confirm v3 and v4 coexist. The v3 loader is chosen when any `collections/tc_col*`
file exists, otherwise v4.

v4 loader behaviour (observed): each directory in `collections/` must contain `_info.json`
(collection object); every sub-directory with `_info.json` is a folder (its `containerId` is the
parent folder's `_id`); every other `.json` file is one request. Request file names are a
slug of the request name plus `.json`.

Legacy-to-v3 migration joins requests to collections by `request.colId === collection._id`.

## Field names

Request: `_id`, `colId`, `containerId` (folder `_id` or empty), `name`, `url` (includes the
query string), `method`, `sortNum`, `created`, `modified`, `headers[{name,value,isDisabled}]`,
`params[{name,value,isDisabled,isPath}]`, `body{type, raw, form[], files[], graphql{query,variables}}`,
`auth{type, basic{username,password}, bearer, bearerPrefix}`, `tests[{type,custom,action,value}]`,
`docs`.

- `body.raw`, `graphql.query`, `graphql.variables` and `docs` can be either a string or an array
  of lines (the loader normalizes strings into line arrays and joins with `\n` on use).
- `body.type` values seen: `json`, `text`, `xml`, `formencode`, `formdata`, `graphql`, `binary`, `none`.
- `auth.type` values seen: `none`, `inherit`, `basic`, `bearer`, `oauth2`, `aws`, `ntlm` (and more).
- Test types include `res-code`, `res-body`, `res-time`, `Content-Type`, `custom-header`,
  `json-query`, `set-env-var`.

Collection/folder: `_id`, `colName` (collection) / `name` (folder), `sortNum`, `folders[]`,
`settings{auth, headers, tests, options, envId}`.

Environment: `_id`, `name`, `default`, `global`, `local`, `sortNum`, `data[{name, value, encrypted?}]`.
Values with `encrypted: true` are encrypted by Thunder Client; our importer does **not** decrypt
them. It reports their names so the user can re-enter values in `.env.<environment>`.

Exports: `{ "client": "Thunder Client", "collectionName", "dateExported", "version", "folders", "requests", "settings" }`
and `{ "client": "Thunder Client", "environmentName", "data" }`.

## Limits of this evidence

- No real user data was available on this machine (Thunder Client is not installed here), so the
  test fixtures in `test/fixtures/thunder/` are hand-written to match the shapes above.
  Validate against a real export before claiming full fidelity.
- The bundle may contain branches not exercised by the fixtures (e.g. other auth types).
