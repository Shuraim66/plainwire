# OpenAPI sync

Post-launch 11. **Plainwire: Sync with OpenAPI File...** (Command Palette or a collection folder's context menu) re-imports an updated OpenAPI 3.0 / 3.1 file into an existing collection without overwriting your edits.

## How it works

Since this release every request imported from OpenAPI carries an additive `origin` field:

```json
"origin": {
  "source": "openapi",
  "op": "GET /pets/{id}",
  "operationId": "getPet",
  "base": { "method": "…", "url": "…", "params": "…", "headers": "…", "body": "…", "auth": "…", "docs": "…" }
}
```

`base` holds a short hash of each synced field as last imported or synced. Sync compares three versions per field (base, your file, the new spec):

| Spec changed? | Your file changed? | Result |
| --- | --- | --- |
| no | any | your file is kept |
| yes | no | the spec value is taken |
| yes | yes, to the same value | nothing to do (base advances) |
| yes | yes, differently | **conflict**: your version is kept and reported (again on every sync, until the two match) |

- Only `method`, `url`, `params`, `headers`, `body`, `auth` and `docs` are synced. The name, file name, order, assertions, captures, settings, mock response and anything else are never touched.
- Operations are matched by `op` (method and path template). If not found, they are matched by `operationId`, so a renamed path updates the same file.
- New operations are added as new files (in their tag folder, created when missing).
- Operations no longer in the spec are **listed, never deleted**. Requests without an `origin` (hand-made, or imported from another format) are left alone.
- Literal secrets in the new spec go to `.env` as `{{VARS}}`, exactly like import.

## Safety

- A preview is written to the Plainwire output channel first. Nothing is written until you click **Apply Sync** in the modal.
- Files are only written inside the chosen collection under the requests folder (safe-target checks). Symlinks are not followed.
- The spec is parsed like the importer: YAML safe schema, internal `$ref`s only, never a network or file fetch.

## Not yet

- Environments (`servers`) are not synced. Edit `baseUrl` by hand if the servers changed.
- No per-field "take theirs" button for conflicts. To accept the spec's version, make the file match it (or delete the field's entry from `origin.base` and sync again).
- Collections imported before this release have no `origin`. Re-import once to get one.
- No CLI command yet.
