# Folder settings: inherited headers and auth

Put a `_folder.json` in any folder of the requests folder, including the requests folder itself:

```json
{
  "kind": "folder",
  "version": 1,
  "headers": [{ "name": "X-Tenant", "value": "{{tenant}}" }],
  "auth": { "type": "bearer", "token": "{{token}}" }
}
```

To create one, right-click a folder and choose **Edit Folder Settings**.

## Headers
- Every enabled header is added to every request in that folder and its sub-folders. Outer folders are applied first.
- A header with the same name (in any case) set by a closer folder or by the request replaces the inherited one. This applies even when the request's header is disabled, so a request can switch an inherited header off.

## Auth
- Only requests whose Auth is **Inherit** (`"auth": { "type": "inherit" }`) use folder auth. They take it from the closest folder that has auth.
- A folder whose auth is missing or set to `inherit` passes the lookup to the folder above it.
- If no folder has auth, no auth is sent.

## Where it applies
Folder settings apply everywhere a request is sent or exported:

- the editor
- the runner
- load tests
- pre-run requests
- the extension MCP server
- copy as cURL and snippets
- exports
- the Go CLI: `plainwire run`, `plainwire load` and `plainwire mcp`

`_folder.json` files outside the requests folder are never read. For the CLI, that is the `plainwire/` (or legacy `api/`) folder under `--root` when the run path is inside it, otherwise `--root`. Symlinked `_folder.json` files are ignored.

If a `_folder.json` is broken, the requests below it are not sent. The error names the file.

Use `{{VARIABLES}}` from `.env` for secrets. Like request files, `_folder.json` is meant to be committed.

## Editor
- Inherited header names are listed under the Headers table.
- With Auth set to Inherit, the Auth tab says which folder's auth will be used.
- Values are never shown there.
- The editor's list updates when the request is reopened or reloaded.
