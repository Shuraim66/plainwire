# Window 4 status — 2026-12-16 (PKT)

**Model:** Claude Opus 5.5 working alone. 0 subagents, no swarm, no Codex.
**Rules followed:** nothing pushed or published; one local commit per item; no Claude co-author trailer on any commit; no Pro gating; MQTT excluded; project MCPs that were disabled are still disabled (verified only, nothing changed). claude.ai Docs and Figma tools appeared in the tool list but were not called.

## Items vs list
| Item | State | Commit(s) |
|---|---|---|
| gRPC client and bidi streaming | done | ca79437 |
| gRPC mTLS, compression, health check, Copy as grpcurl | done | 8eea38d, f9ae88f |
| Inherited auth and headers at folder level (`_folder.json`) in TS and Go | done | f787feb |
| Importers: Insomnia (v4 JSON, v5 YAML), Bruno, HAR | done | 57dcebf |
| Exporters: Postman, OpenAPI, .http | done | 4939b53 |
| NTLM auth (NTLMv2) | done (Go CLI refuses it clearly and sends nothing) | ac01c3f |
| Docs tab polish | **not started** | — |
| Proxy HTTP/HTTPS/SOCKS | **not started** (optional item) | — |

Window 3 parked item still open: GraphQL builder improvements (auto-declare variables, keep comments, aliases and fragments, save schema path).

## Numbers (start of Window 4 → end)
- TS tests (vitest): 1022 → **1052**, 81 files, all passing. `tsc --noEmit -p .` (this also checks the tests) and `eslint src` are clean.
- Go top-level tests: 133 → **137**, all passing; `go vet ./...` is clean.
- VSIX size: 1,843,647 → **1,872,443 bytes** (40 files).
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
- Proxy support is not built. Go's `http.Transport` probably honours `HTTP(S)_PROXY` by default, but this has **not been verified**.
- Commit 8eea38d alone fails tsc on one test's typing; the next commit, f9ae88f, fixes it.

## Not checked in the GUI (headless tests and the happy-dom harness only) — how to retest
1. **Import**: run Plainwire: Import, pick a HAR file, an Insomnia v4 `.json` or v5 `.yaml` export, and a Bruno folder. Check the requests, folders and auth in the tree.
2. **Export**: run Plainwire: Export Collection, pick a folder, and export as Postman, OpenAPI and .http. Open each file in Postman, Swagger Editor and the REST Client extension.
3. **Folder settings**: right-click a folder, choose Edit Folder Settings, and add a header and bearer auth. In a request, set Auth to Inherit. The editor should show the inherited names, and Send should include both.
4. **gRPC**: run a client-streaming or bidi method, use Send message several times, then End stream. Run Health check. Set compression to gzip. Configure mTLS with a PEM cert and key plus a CA against a TLS server. Use Copy as grpcurl and run the copied command.
5. **NTLM**: on an IIS site, or another NTLM endpoint, with Windows auth, pick NTLM auth with `DOMAIN\user` and `{{PASSWORD}}` from `.env`, and expect a 200. Repeat in Run Folder and through MCP run_request.

## Resume point
Start with Window 4's **Docs tab polish**, then the optional **proxy** item (HTTP/HTTPS/SOCKS, user settings plus system/env proxy, through an undici dispatcher), then the GraphQL builder improvements.

## Sign-in
The Claude sign-in on this PC expires around **Dec 22–25, 2026**. It has not been renewed, as instructed.
