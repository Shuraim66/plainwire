# Migrating from Thunder Client

Last reviewed: 2026-12-15. Thunder Client menu names below are as seen in its public docs and recent versions; they may differ slightly in your version. Everything Plainwire does on its side is described from this repository's code and tests.

Plainwire only **reads** Thunder Client data. It never changes or deletes it, so you can keep using both while you switch.

## 1. Get your data out of Thunder Client

You have two options. You do not need to export anything for option A.

**A. Let Plainwire find it (recommended).** Run **Plainwire: Import from Thunder Client**. It looks in:

- Thunder Client's global storage for VS Code, VS Code Insiders, VSCodium, Cursor and Windsurf (`.../User/globalStorage/rangav.vscode-thunder-client`);
- `thunder-tests/` in your open workspace folders (Thunder Client's "save to workspace" option);
- the folder in the `thunder-client.customLocation` setting, if set.

All four storage layouts are supported: exported files, the legacy `thunderCollection.json` / `thunderEnvironment.json`, the v3 split files (`collections/tc_col_*.json`) and the v4 folder tree (`collections/<name>/_info.json`).

**B. Export files by hand.** In Thunder Client, open the **Collections** tab, use the collection's `...` menu and choose **Export**; do the same for each environment in the **Env** tab. Then run **Plainwire: Import from Thunder Client** and pick the exported JSON files (or a data folder).

## 2. Import

1. Open the repository the requests belong to.
2. Run **Plainwire: Import from Thunder Client** (or **Plainwire: Import...**, `Ctrl+Alt+I` / `Cmd+Alt+I`).
3. Read the **Import preview**. It lists every file that will be written, renames for name clashes, the `.env` files and variable *names* secrets will move to, variables you need to fill in, warnings and skipped items. Nothing is written until you press **Import**.
4. The final report is in the **Plainwire** output channel.

Requests land in `plainwire/<collection>/...`, one JSON file per request. Importing again never overwrites: a second copy goes to `name-2/`.

## 3. Environments and secrets

- Thunder environments become entries in `plainwire/environments.json`.
- Values that look secret (`token`, `secret`, `password`, `apiKey`...) go to `.env.<environment>` instead, and literal bearer tokens, basic passwords and `Authorization` / `X-API-Key` / `Cookie` header values in requests are replaced by `{{VARIABLE}}` placeholders with the values appended to `.env`. Existing `.env` keys are never changed.
- Variables Thunder Client stored **encrypted** cannot be read. Their names are listed in the report; add the values to `.env.<environment>` yourself.
- Make sure `.env` and `.env.*` are in your `.gitignore` before you commit.
- Pick the active environment with **Plainwire: Switch Environment** (`Ctrl+Alt+E` / `Cmd+Alt+E`).

## 4. What converts

Folders (nested) and request order; method, URL, query and path params; headers (including disabled ones); JSON, text, XML, form and GraphQL bodies; none / basic / bearer auth, including auth **inherited** from folders and the collection; OAuth2 client credentials; collection and folder headers and `baseUrl`; request notes; and tests that can be written declaratively (status code, response time, body contains, Content-Type and other headers, `json.*` equal / not equal / type / is JSON, inherited folder tests) as Plainwire assertions.

## 5. What warns (and is not converted)

Each of these is listed per request in the preview and report:

- OAuth2 grants other than client credentials (set them up again in the Auth tab; Plainwire supports authorization code + PKCE), AWS / NTLM and other auth types (Plainwire has AWS SigV4 and Digest; NTLM is not supported);
- file fields in form-data and binary bodies (re-pick the file in the editor);
- pre- and post-request scripts (Plainwire has no scripting; use **captures** for chaining, see [CAPTURE.md](CAPTURE.md));
- tests that cannot be expressed declaratively, such as `set-env-var` or `.length` comparisons;
- encrypted environment values (names only, see above).

Requests whose URL starts with `ws://` / `wss://` become WebSocket requests, and a body-less GET with `Accept: text/event-stream` becomes an SSE request; each mapping is reported.

## 6. Run the same requests in CI

The Go CLI reads the same files:

```sh
cd cli && go build -o plainwire ./cmd/plainwire      # or download a release binary once published
plainwire run plainwire/ --env ci --var-from-env API_TOKEN \
  --allow-host https://staging.example.com \
  --reporter junit --output reports/plainwire.xml
```

- Secrets come from CI secrets through `--var-from-env NAME`; the process environment is never read implicitly.
- `--allow-host` pins the run to the hosts you expect.
- Exit code `0` all passed, `1` a request failed, `2` usage or configuration error.

See the README section "Command line runner (CLI)" for all flags.
