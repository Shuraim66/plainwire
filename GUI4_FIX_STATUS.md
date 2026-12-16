# GUI pass 4 fix run - status (2026-12-17, PKT)

**Model:** Claude Opus 5.5, working alone. No subagents, no Codex. Started at HEAD f9a3b45 (as expected).
**Rules followed:** one local commit per item, no Claude co-author trailer on any commit, nothing pushed or published.

## Items
| # | Item | State | Commit |
|---|---|---|---|
| 1 | Load panel: aligned grid (label / control / help rows), Start in its own action row with the run length; "Load: undefined" fixed (the editor posted `{type, file}` with no name; title now falls back to the request's name, then the file name) | done | dce40f7 |
| 2 | Stale WS "Not connected." banner: cleared on open, on every incoming event and on Ping; a late "Not connected" error that arrives after open is ignored | done | 7897cf0 |
| 3 | Headers: trim names/values on send (TS + Go) and on save; friendly message with Auth tab / Authorization hint instead of the raw `Headers.append` error (nothing sent); raw `Authorization` bare token gets `Bearer ` (case-insensitive, trimmed, no double prefix). TS and Go share golden cases in `test/fixtures/parity/headers.json` | done | a677942 |
| 4 | Load chart: VUs own the left axis, req/s on its own scale, latency right axis, hover tooltip with each second's values. Result history (VS Code workspace storage, newest 50) with Delete selected / Clear, and Compare of 2 to 4 runs with % deltas | done | 4d0ecda |
| 5 | GraphQL: schema auto-fetch on URL paste/blur, only when nothing needs confirming (host already trusted, vars resolve, auth not OAuth2/Inherit); otherwise the toolbar says why and Fetch schema goes through the host gate. Explorer open by default. GraphQL mode shows only the GraphQL body (other types under HTTP) | done | 48a32c8 |
| 6 | MCP: plug button "Set up MCP" on the Requests view toolbar, in its ... menu and in the welcome view | done | 33a59ac |
| 7 | Scripts tab: pre/post in full-width Monaco editors (JavaScript highlighting, follows the VS Code theme: dark in dark themes; textarea fallback). Script-only requests now get the Tests tab (previously dropped when the request had no expect/capture) and a labelled "Script logs" tab even when empty | done | 4e6517a |
| 8 | Proxy: Proxy box in the request Settings tab (how this URL connects, never credentials; WS/Socket.IO/gRPC say "connect directly"), buttons Proxy settings... and Set proxy credentials...; new command Plainwire: Proxy Settings...; docs/PROXY.md "Where to find it" | done | 0bd3ed4 (+ WS note in 603ac7f) |
| 9 | README Features list covers protocols, importers (incl. Insomnia, Bruno, HAR), exporters, auth, scripts, runner, load, mock, MCP, proxy, CLI; commands table and proxy settings added; old "no scripting" sentence corrected; Marketplace description + 5 keywords (25 total). Every palette-only command now in the Requests view ... menu (License Status offers Enter/Remove key). CHANGELOG entry. Hyphens only, no em dashes (checked by a test) | done | 603ac7f |
| - | Extra: `npm run smoke` had been failing since 3f55fc2 (stub lacked `ctx.secrets`); fixed the stub | done | a9de33d |

## Numbers
- TS tests (vitest): **1088 / 83 files → 1119 / 87 files**, all passing. `tsc --noEmit` clean, `eslint src test` clean, `npm run smoke` OK (48 commands registered = contributed).
- Go: one new top-level test (`TestHeaderNormalizationParity`): **138 → 139** in the previous report's terms. (Counting `=== RUN Test...` lines gives 140 now, 139 `func Test` at f9a3b45; either way +1.) `go test ./...` all pass, `go vet ./...` clean.
- VSIX: **1,883,620 → 2,028,988 bytes** (40 files). Most of the +145 KB is the Monaco JavaScript/TypeScript tokenizer for the Scripts tab.
- Isolated install check passed: `code --user-data-dir $D/u --extensions-dir $D/e --install-extension plainwire-0.1.0.vsix` lists `shuraim.plainwire@0.1.0`.
- No new dependencies.

## Behaviour notes to be aware of
- Item 3: a raw `Authorization` value with no space now always gets `Bearer `. APIs that want a bare key in `Authorization` (some do, e.g. Linear personal API keys) will now get `Bearer <key>`, and there is no opt-out yet. I built it as requested but am flagging it: a setting to turn it off may be needed.
- Item 3: header values with characters outside Latin-1 (for example emoji) are refused with the friendly message in both TS and Go (Go previously sent them as UTF-8 bytes).
- Item 4: history lives in VS Code workspace storage, not in the repo, and is shared by all load panels of that workspace.
- Item 5: auto-fetch is skipped for auth type Inherit as well as OAuth2 (folder auth could be interactive OAuth2); the status line says so.

## NOT verified in the GUI (happy-dom harness and headless tests only). Retest steps
Nothing below has been seen in a real VS Code window. Do not treat these as fixed until retested.
1. **Load panel layout/title**: open a request, click Load Test in the editor toolbar. Tab title must be `Load: <request name>`. Fields should sit in an even grid with help text under each, Start on its own row with "Runs for N s in total." next to it. Resize the panel narrow and wide. Repeat from a folder's context menu (title = folder name).
2. **Load chart + history**: run a 15 s ramp (target 20 VUs) against a local server. The purple VU line should rise visibly even when req/s is in the hundreds. Hover the chart: a tooltip with t, VUs, req/s, latency, errors, total follows the mouse; it disappears when leaving. After two runs, History lists both; tick both, Compare shows deltas; Delete selected and Clear history work; reopen the panel and history is still there.
3. **WS banner**: connect to a WebSocket echo server, press Ping and Send message several times, including pressing Send message during "Connecting...". The "Not connected." banner must not remain once connected.
4. **Headers**: add header ` X-Key ` with value ` abc ` (spaces) and send to an echo server; it arrives as `X-Key: abc`, and the saved JSON is trimmed. Header name `Authorization: Bearer x` → the response panel shows the friendly message with the Auth tab hint, nothing sent. Header `Authorization` = `abc123` → server receives `Bearer abc123`; `Bearer abc123` stays single. Repeat the last case with the Go CLI `plainwire run`.
5. **GraphQL**: new GraphQL request, paste `https://countries.trevorblades.com/` into URL. First time (untrusted) the toolbar says the host is not trusted; press Fetch schema, choose Always allow. Change URL away and paste it again: schema loads automatically, explorer visible without clicking. The Body tab shows no JSON/Form/File buttons in GraphQL mode; switching protocol to HTTP shows them.
6. **MCP button**: Plainwire activity bar → Requests view toolbar shows a plug icon; clicking runs Set up MCP. The ... menu also lists it, and the empty-workspace welcome view has a Set up MCP link.
7. **Scripts**: Scripts tab shows two full-width code editors with JavaScript colours in a dark theme (and light theme). Type a post script `pw.test('ok', () => pw.expect(pw.response.code).to.equal(200)); console.log('hi')` on a request without assertions; send. Response panel has Tests (`post-request test: ok`) and Script logs (`[post] hi`). A request with scripts that log nothing shows "The scripts logged nothing.".
8. **Proxy**: open a request's Settings tab. With no proxy: "No proxy configured...". Click Proxy settings... (settings UI filtered to plainwire.proxy), set `http://127.0.0.1:8080`, return: the line names the proxy (re-open the tab to refresh). A localhost URL says it connects directly. A WebSocket request says the proxy is not used. Set proxy credentials... prompts for username/password.
9. **... menu**: open the Requests view ... menu; it should list Load Test, Start/Stop Mock Server, Export Collection, Export Last Run as HTML Report, Sync with OpenAPI, Captured Variables, Manage Cookies, Clear OAuth2 Tokens, Manage Trusted Hosts, Proxy Settings, Set/Clear Proxy Credentials, License Status. Check the menu is not overwhelming; regroup if it is.
10. **Listing**: read the README Features section and the Marketplace description (in the VSIX details page of the Extensions view) for accuracy.

## Gaps left
- History compare is basic (numbers table, no overlaid charts).
- The Proxy box line does not live-update when settings change while the tab is open; re-open the tab.
- The Go CLI still does not run scripts, pre-run requests or NTLM (unchanged).
- Screenshots still to be taken before publishing.

## Usage
No usage limit was hit during this run. Tree is clean after the status commit.
