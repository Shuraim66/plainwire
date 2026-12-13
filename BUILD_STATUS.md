# BUILD_STATUS - Local API Client v0.1.0

Build date: 2026-12-14. Built by Claude Opus 5.5 (single session, no model switch).
Repo: `/home/alpha/products/vscode-api-client` (local git only, 6 commits, no remote, nothing pushed or published).

## Summary

| Check | Result | Evidence |
| --- | --- | --- |
| Typecheck (`tsc --noEmit`, strict) | PASS | clean |
| Lint (`eslint src test`, typescript-eslint recommended) | PASS | clean |
| Unit tests (`vitest run`) | PASS | 6 files, **55 tests**, all passing |
| Activation smoke test (`npm run smoke`) | PASS | bundled `dist/extension.js` activates against a stub `vscode` API; all 13 contributed commands register |
| Package (`vsce package`) on Node 20.20.2 | PASS | `local-api-client-0.1.0.vsix`, 11 files, **40,569 bytes (39.6 KB)** |
| Package on system Node 24.5.0 | PASS | also succeeded, same size, no segfault (out to a temp path) |
| Install into real VS Code 1.148 | PASS | `code --install-extension` into an isolated temp profile/extensions dir succeeded; `--list-extensions` shows `shuraim.local-api-client@0.1.0` |
| Interactive GUI test in VS Code | NOT RUN | no display / Xvfb on this PC, so the webview editor, tree and runner panel have **not** been clicked through by a human or driver. See next steps. |

VSIX path: `/home/alpha/products/vscode-api-client/local-api-client-0.1.0.vsix` (gitignored, rebuild with `npx vsce package --no-dependencies` on Node 20).

## What was built

Working (implemented, unit-tested where the logic is pure):

- **Git-native storage**: requests are one JSON file each under `api/` (configurable), folders are collections. Stable key order, 2-space indent, trailing newline for small diffs. Non-request JSON files in `api/` are ignored; invalid request files show a warning icon in the tree.
- **Tree view** (activity bar): collections and requests from files, new request (method prefix supported, e.g. `POST Create user`), new folder, rename (renames file to match), delete (to trash with confirmation), refresh, auto-refresh on file changes (git checkout, external edits).
- **Webview request editor**: method, URL, query params, headers (enable/disable per row), body (none, JSON with Format button, text, XML, form URL-encoded, multipart form, GraphQL query + variables), auth (none, basic, bearer with custom prefix), settings (name, expected status, notes). Autosaves to the file. Send with button, Enter in URL, Ctrl+Enter, or Ctrl+Alt+Enter. Cancel in-flight request.
- **Response view**: status, time, size, headers table, body pretty-printed with a small DOM-based JSON highlighter (no innerHTML), binary detection, 5 MB display cap, copy body. **History**: last 20 responses per editor, in memory only, never written to disk.
- **Environments**: `api/environments.json`, `{{var}}` substitution in URL, params, headers, body, auth. Active environment in VS Code workspace state (not a committed file), status bar picker, create/edit environments. `.env` and `.env.<env>` supported. Unresolved variables are shown as a warning.
- **Importers**: Thunder Client (exports + legacy + v3 + v4 local layouts, auto-discovery) and Postman (collection v2.0/v2.1 + environment). Preview confirmation, report in the output channel, source never modified, existing files never overwritten, secrets moved to `.env` files.
- **Collection runner**: sequential run of a folder (or all), pass/fail on `expect.status` or any 2xx, results panel with live updates, close panel to cancel.
- **Commands and keybindings**: Send `Ctrl/Cmd+Alt+Enter`, New Request `Ctrl/Cmd+Alt+N`, Import `Ctrl/Cmd+Alt+I`, Switch Environment `Ctrl/Cmd+Alt+E`, plus Run Collection, Import Thunder, Import Postman, Edit Environments.
- **Privacy**: no telemetry, no analytics, no account, no network calls except user-sent requests (Node built-in `fetch`). Webviews use strict CSP with nonce; the runner panel has scripts disabled.
- **Assets/docs**: README (positioning, format docs, importer guide, privacy, screenshots placeholder), CHANGELOG, MIT LICENSE, `.vscodeignore` (VSIX ships only `dist/`, `media/` and docs), original icon drawn in code (`scripts/make_icon.py`: git branch turning into a request arrow, teal tile), activity-bar SVG drawn by hand.

Stubbed / not in v1: see Known gaps.

## File format schema (version 1)

Fully documented in README "File format". Short version:

```json
{
  "kind": "request", "version": 1, "name": "Create user", "method": "POST",
  "url": "{{baseUrl}}/users", "seq": 20,
  "params":  [{ "name": "notify", "value": "true", "enabled": false }],
  "headers": [{ "name": "Accept", "value": "application/json" }],
  "body": { "type": "json", "content": "{\"name\":\"Ada\"}" },
  "auth": { "type": "bearer", "token": "{{API_TOKEN}}" },
  "expect": { "status": 201 }, "docs": "optional notes"
}
```

- `kind` marks our files (other JSON is ignored). `version` is checked: newer versions are refused, not misread.
- body types: `none | json | text | xml | form-urlencoded | form-data | graphql`. auth types: `none | basic | bearer`.
- Environments: single `api/environments.json` (`{"kind":"environments","version":1,"environments":{"dev":{...}}}`). Chosen over per-env files because one small file diffs well and keeps the tree clean; secrets are excluded by design.
- Variable lookup: `.env.<active>` > `environments.json[active]` > `.env`. Single-pass substitution (no recursive expansion).

## REA usage and findings

What REA did:

- `npx rea-agents@latest --help` failed on the PC's Node 24.5.0 (REA 7.1.0 needs Node >= 24.22.1). Installed Node 24.24.0 (and Node 20.20.2 for packaging) with nvm in user space; nvm default left at 26.9.0. No sudo, `rea setup` **not** run, agent config untouched.
- Thunder Client is not installed on this PC (`~/.vscode/extensions` and `~/.config/Code/User/globalStorage` have no `rangav.vscode-thunder-client`). Downloaded the public VSIX (v3.2.7, 1.8 MB) into `/tmp/tc-vsix/`, extracted, never installed or executed.
- Ran `rea analyze-javascript-application /tmp/tc-vsix/x/extension --source-path dist/extension.js --semantic-analysis structure-only`. It parsed the 4.3 MB minified bundle inertly, recovered the webpack module graph and wrote a 497 KB evidence bundle (`/tmp/rea-work/tc-evidence.json`). It hit a resource limit ("more than 524288 alias states") during member-mutation analysis, so storage relationships were only partly recovered.

Honest attribution: REA confirmed the bundle structure and gave a safe, non-executing way to inspect it, but the **field-level storage schema came mainly from targeted string inspection** (grep / Python slicing of the same bundle around the storage constants and loader code). Total REA effort about 15 minutes, under the 25-minute cap.

Storage format evidence (details in `docs/THUNDER_FORMAT.md`):

- Data root: VS Code `globalStorage/rangav.vscode-thunder-client/`, or `<workspace>/[workspaceRelativePath/]thunder-tests/` with "save to workspace", or `thunder-client.customLocation`.
- Legacy: `thunderCollection.json` (collections), `thunderclient.json` (requests with `colId`), `thunderEnvironment.json`.
- v3: `collections/tc_col_*.json` (one collection with `folders[]` and inline `requests[]`), `environments/tc_env_*.json`.
- v4: `collections/<name>/_info.json` (collection), sub-folders with `_info.json` (folders), every other `.json` = one request. Loader picks v3 if any `tc_col*` file exists, else v4.
- Field names: `headers/params[{name,value,isDisabled,isPath}]`, `body{type(json|text|xml|formencode|formdata|graphql|binary|none), raw (string or line array), form, files, graphql{query,variables}}`, `auth{type(none|inherit|basic|bearer|oauth2|aws|ntlm...), basic{username,password}, bearer, bearerPrefix}`, `tests[{type:"res-code",action:"equal",value}]`, `docs` (string or lines).
- Environment values with `encrypted: true` are encrypted by Thunder Client (AES constant in bundle). **We do not decrypt them**; their names are reported.

No Thunder Client code, assets, icons or branding were copied. The product name contains no "Thunder".

## Importer coverage and limits

| | Thunder Client | Postman |
| --- | --- | --- |
| Inputs | exported collection/env JSON; legacy, v3, v4 data folders; auto-discovery for Code, Insiders, VSCodium, Cursor, Windsurf, workspace `thunder-tests/`, `customLocation` | collection v2.0/v2.1, environment files |
| Folders | nested via `containerId` / directory tree | nested item groups |
| URL / params | query split into params (disabled kept), `:path` params substituted | string or object URL, query (disabled kept), `:path` variables |
| Bodies | json, text, xml, formencode, formdata (text fields), graphql | raw (json/xml/text by language or content-type), urlencoded, formdata (text fields), graphql |
| Auth | none, basic, bearer (+prefix), **inherit** from folder/collection | noauth, basic, bearer, apikey (header/query), inheritance from collection/folder |
| Tests | `res-code equal` -> `expect.status` | `pm.response.to.have.status(N)` -> `expect.status` |
| Other | collection/folder headers merged, sort order kept, notes kept, uncollected requests kept as "Thunder Uncollected" | collection variables -> environment, `type: secret` -> `.env.<env>` |
| Skipped with a warning | oauth2/aws/ntlm/other auth, form file fields, binary bodies, scripts, other test types, encrypted env values | scripts, digest/oauth/aws/other auth, file uploads, binary bodies, unsupported methods (become GET), v1 collections |

Safety: importers only read; tests snapshot the fixture tree (content + mtime) before and after and assert no change. Writes never overwrite (unique `-2` names), `.env` files only get new keys appended. Literal bearer tokens, basic passwords and secret-looking header values are replaced with `{{VARS}}` and stored in `.env`; a test asserts no secret literal remains anywhere under `api/`.

Limit: **fixtures are hand-written** to match the observed shapes; no real Thunder Client user data was available here. Validate with a real export or data folder before marketing "perfect import".

## Tests

55 tests in 6 files (`npm test`):

- `schema.test.ts` (12): parse/serialize round trip, stable key order, defaults, 7 rejection cases, slug/unique names.
- `variables.test.ts` (13): substitution, single-pass, dotenv parse/serialize, secret heuristic, environment precedence, request building (params, auth, content types, GraphQL, form, explicit Authorization header wins).
- `thunder.test.ts` (12): export tree/order/params/path params/auth inheritance/bodies/tests/warnings, env export, layout detection, legacy/v3/v4 folders, source-unmodified check, candidate dir discovery.
- `postman.test.ts` (8): tree, URL objects, auth inheritance, bodies, status scripts, collection variables, secret env vars, v1 rejection.
- `writer-store.test.ts` (5): secret scrubbing into `.env`, no overwrite on re-import, env merge, store create/rename/scan.
- `runner.test.ts` (5): status checks, sequential run with load errors/unresolved vars/cancel, real HTTP against a local 127.0.0.1 server (body, headers, binary, 404, timeout, connection refused).

## Packaging

- Node **20.20.2** (nvm) with `@vscode/vsce` 3.9.2: success, 39.6 KB VSIX. This is the recommended path per the playbook.
- System Node **24.5.0**: also succeeded. The playbook's segfault warning (Node 22/25) did not reproduce on 24.5.
- Playbook traps applied: no SVG images in README, `publisher`/`repository`/`license` set, PNG icon, `.vscodeignore` allowlist.

## Naming (Shuraim's decision)

Current: package `local-api-client`, displayName "Local API Client - No Account, Git-Native", publisher placeholder `shuraim`, repository URL placeholder `github.com/shuraim/local-api-client`.

**Flag: collision found.** A Marketplace search on 2026-12-14 shows an existing extension `longtd.local-api-client` with display name **"Local API Client"**. The extension ID would still be unique (`shuraim.local-api-client`), but the listing name would be confusing and weak for search. Recommend renaming before publishing.

Three proposals (Marketplace search for each exact term returned 0 VS Code extensions on 2026-12-14):

1. **Plainwire** - displayName "Plainwire - Git-Native REST Client, No Login". Unique, short and brandable (plain files, on the wire). Zero hits means the brand name ranks first when searched; the subtitle carries the high-volume search words "REST Client" and "No Login".
2. **Reqfile** - "Reqfile - REST Client with Requests as Files". Says the core idea (a request is a file), easy to say in a README badge or CLI (`reqfile run api/`), which suits the phase 2 Go CLI. Zero hits.
3. **Inrepo API** - "Inrepo - API Client That Lives in Your Repo". Speaks to teams who want collections in code review. Zero exact hits; "repo" also pulls in git-adjacent searches.

For all three, put "Thunder Client" and "Postman" only in description and keywords as import sources (nominative use), never in the name.

## Known gaps

- No interactive GUI test yet (no display here). Webview behaviour (focus, rendering, autosave) is unverified by hand.
- No screenshots in README (placeholder).
- Editor: no syntax-highlighted body *editor* (plain textarea), no cURL import/export, no code generation, no cookies view, no file uploads in multipart, no binary bodies, no client certificates/proxy settings, no OAuth2/Digest/AWS auth, no pre/post scripts, assertions limited to status code.
- Renaming a request via the Settings tab changes the `name` field but not the file name (tree Rename does both).
- `.gitignore` in the user's workspace is not edited automatically; README tells users to add `.env*`.
- Runner is sequential only, with no data-driven iterations or variable chaining between requests.
- Activation event is `workspaceContains:api/**/*.json` plus implicit view/command activation; workspaces with a custom `localApiClient.folder` activate when the view is opened.
- Multi-root workspaces: only the first workspace folder is used.

## Exact next steps

1. **Naming**: pick a final name (see proposals); update `name`, `displayName`, `repository`, icon text if any, README title. Shuraim's decision.
2. **Manual GUI pass** (about 15 minutes): `code --install-extension local-api-client-0.1.0.vsix`, open a test folder, create/send requests (try https://httpbin.org), switch environments with a `.env`, import a real Thunder Client export and a real Postman collection, run a folder. Capture the two README screenshots.
3. **Real-data import check**: run the Thunder importer on a real Thunder Client data folder or export (ask a migrating user for a sanitized sample). Add it as a fixture.
4. **Publisher accounts (Shuraim's clicks)**: create the VS Code Marketplace publisher at https://marketplace.visualstudio.com/manage (Microsoft account + Azure DevOps PAT with Marketplace > Manage scope), and an Open VSX namespace (GitHub sign-in, Eclipse Publisher Agreement, token). Set the real `publisher` id. Publish Open VSX first (reaches Cursor, Windsurf, VSCodium), then Marketplace. Not done here, needs explicit approval.
5. **Paddle**: apply for a Paddle seller account for the future Pro license (e.g. team features, OpenAPI sync). The free core, including file storage, stays free. Not started this run.
6. **Phase 2 Go CLI runner** (design hooks already in place): the CLI reads the same files. Contract: walk `api/` (or a sub-folder) for JSON with `"kind": "request"`, order by `seq` then name, folders alphabetically after requests; resolve variables `.env.<env>` > `environments.json[env]` > `.env`; pass = `expect.status` or any 2xx. `src/runner/runner.ts` and `src/http/build.ts` are pure and serve as the reference behaviour; port their tests as golden cases. Output JUnit XML for CI.
7. Fast follow-ups: cURL import/export, multipart file fields, OAuth2 client credentials, response assertions beyond status, request chaining.
