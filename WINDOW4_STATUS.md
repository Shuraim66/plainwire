# Window 4 status — 2026-12-16 evening (PKT), after resume 2

**Model:** Claude Opus 5.5 working alone. 0 subagents, no swarm, no Codex.
**Rules followed:** nothing pushed or published; one local commit per item; no Claude co-author trailer on any commit; no Pro gating; MQTT excluded; project MCPs that were disabled are still disabled (verified only, nothing changed). claude.ai Docs and Figma tools appeared in the tool list again in resume 2. They were not called, and nothing was changed.

## Items vs list
| Item | State | Commit(s) |
|---|---|---|
| gRPC client and bidi streaming | done | ca79437 |
| gRPC mTLS, compression, health check, Copy as grpcurl | done | 8eea38d, f9ae88f |
| Inherited auth and headers at folder level (`_folder.json`) in TS and Go | done | f787feb |
| Importers: Insomnia (v4 JSON, v5 YAML), Bruno, HAR | done | 57dcebf |
| Exporters: Postman, OpenAPI, .http | done | 4939b53 |
| NTLM auth (NTLMv2) | done (Go CLI refuses it clearly and sends nothing) | ac01c3f |
| Docs tab polish | done | a486031 |
| Proxy HTTP/HTTPS CONNECT + SOCKS5/5h (settings, VS Code http.proxy, env, SecretStorage creds, fails closed) | done | 3f55fc2 |
| GraphQL builder (Window 3 parked): auto-declare variables, keep comments, aliases + fragments in tree, save schema path | done | f5d33e4 |

**Window 4: 8/8 done, plus the parked GraphQL item.** The build queue is complete. The launch gates are now: Shuraim's GUI retest, screenshots, and approval to push and publish.

## Numbers
- TS tests (vitest): 1022 at the start of Window 4 → 1052/81 files at 511f0dd → **1088 / 83 files** at f5d33e4. All pass. The counts after the docs commit (a486031) and the proxy commit (3f55fc2) were **not recorded separately**, so the +36 covers docs, proxy and GraphQL together. `tsc --noEmit` and `eslint src test` are clean.
- Lint: `eslint src test` was failing on two `any` casts in `test/exporters.test.ts`, introduced by 4939b53. Both now have a per-line `eslint-disable-next-line`, the same approach other tests use. The rule itself did not change.
- Go top-level tests: 133 → 137 (511f0dd) → **138**, all passing; `go vet ./...` is clean.
- VSIX size: 1,843,647 → 1,872,443 (511f0dd) → **1,883,620 bytes** (40 files), packaged 18:47 PKT on Dec 16.
- No new dependencies. The work reuses js-yaml, grpc-js, protobufjs, undici and node:crypto; MD4 is written in pure JS because OpenSSL 3 disables it.

## Install (isolated check passed: `shuraim.plainwire@0.1.0` is listed)
```
npm run package
D=$(mktemp -d); code --user-data-dir $D/u --extensions-dir $D/e --install-extension plainwire-0.1.0.vsix
```

## Test examples changed (rule unchanged)
`ntlm` is now a valid auth type, so the "unknown auth type" test examples switched from `ntlm` to `kerberos`. The rule that rejects unknown types did not change. The three places are `cli/internal/model/model_test.go`, `test/edge-cases.test.ts:136` and `test/schema.test.ts:48`.

## Honest gaps
- The Go CLI does not do scripts, pre-run requests or NTLM. Its `plainwire mcp` has no cookie jar. Streaming is not available over MCP.
- Go CLI proxy: env proxies only (no settings), verified by a subprocess test. See docs/PROXY.md.
- GraphQL: the rule that a saved schema path is read only inside the workspace (in `editorPanel.readSchemaFile`) is extension-host code and has **no automated test**. Fetch schema from the URL does not clear a saved `schemaFile`; on reopen, the session cache is used first.
- MCP streaming (WS/SSE/Socket.IO/gRPC over MCP) was **not built**. It was optional and was left out to save usage.
- Commit 8eea38d alone fails tsc on one test's typing; the next commit, f9ae88f, fixes it.

## Not checked in the GUI (headless tests and the happy-dom harness only) — how to retest
1. **Import**: run Plainwire: Import, pick a HAR file, an Insomnia v4 `.json` or v5 `.yaml` export, and a Bruno folder. Check the requests, folders and auth in the tree.
2. **Export**: run Plainwire: Export Collection, pick a folder, and export as Postman, OpenAPI and .http. Open each file in Postman, Swagger Editor and the REST Client extension.
3. **Folder settings**: right-click a folder, choose Edit Folder Settings, and add a header and bearer auth. In a request, set Auth to Inherit. The editor should show the inherited names, and Send should include both.
4. **gRPC**: run a client-streaming or bidi method, use Send message several times, then End stream. Run Health check. Set compression to gzip. Configure mTLS with a PEM cert and key plus a CA against a TLS server. Use Copy as grpcurl and run the copied command.
5. **NTLM**: on an IIS site, or another NTLM endpoint, with Windows auth, pick NTLM auth with `DOMAIN\user` and `{{PASSWORD}}` from `.env`, and expect a 200. Repeat in Run Folder and through MCP run_request.

6. **Docs tab**: open a request, go to the Docs tab, write Markdown with a heading, a list, a link and raw `<script>`. Preview should render it, the HTML should show as text, and the link should open through VS Code. Export as .http and check that the docs appear as comments.
7. **Proxy**: set `plainwire.proxy` to an HTTP proxy (for example mitmproxy) with credentials, then send over https. The proxy should see the CONNECT, and the credentials should be masked in the UI and logs. Repeat with `socks5h://`. Add a host to `proxyBypass`. Stop the proxy, and the send should fail with no direct fallback. Also try SSE, Run Folder, load test and MCP.
8. **GraphQL builder**: Fetch schema or use Schema file..., then open Explorer. Type `$id` in an argument: the operation should get `($id: ID!)` and Variables should get `"id": null`. Comments in the query should survive ticking and unticking. A field selected through `...Frag` should be ticked and greyed with "via Frag", and an alias should show "as x". Reopen the request: the schema should reload from the saved file.

## Resume point
The build queue is complete. Next come Shuraim's GUI retest (steps 1–8), screenshots, and approval to push and publish. Optional work not done: MCP streaming protocols.

## Sign-in
The Claude sign-in on this PC expires around **Dec 22–25, 2026**. It has not been renewed, as instructed.
