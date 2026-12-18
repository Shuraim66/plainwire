# Pre-release legacy cleanup status

Base: 3daff84. Plainwire was never released, so the `api/` → `plainwire/` migration and the `plainwire.folder` fallback had no users to protect. Removed rather than hidden.

## Removed
1. **Setting `plainwire.folder`** — dropped from `package.json` contributes; `configuredFolder` reads only `plainwire.requestsFolder`; config-change listener watches only that key.
2. **One-time `api/` move offer** — `offerLegacyMigration`, its workspaceState key `plainwire.legacyApiMigrationOffered`, and `LEGACY_REQUESTS_FOLDER` / `shouldOfferMigration` / `migrateLegacyFolder` / `hasPlainwireFiles` deleted. `src/model/folder.ts` is now `DEFAULT_REQUESTS_FOLDER` + `pickFolderSetting(requestsFolder)`.
3. **CLI `api/` fallback** — `DefaultRequestsDir` always returns `<cwd>/plainwire`; affects `plainwire run` (no path), `plainwire mcp` (no `--requests-folder`) and `FolderBoundary`. Help text no longer says "or legacy api/". Explicit paths such as `plainwire run api/x` still work.
4. **Docs** — README (folder section, CLI example, settings table), docs/FOLDER_SETTINGS.md, CHANGELOG Launch polish 1/3 entries rewritten without migration/deprecation wording; new "Pre-release cleanup" CHANGELOG entry.
5. **"Older version" wording** — load history summary-only note (media/load.js, src/load/history.ts) and docs/OPENAPI_SYNC.md "imported before this release"; same code paths, wording only.

## Kept on purpose
"Legacy"/"deprecated" that describe other tools' formats: Thunder Client legacy storage layout, Postman `tests[]`/`postman.*` legacy APIs, GraphQL `@deprecated` fields, OpenAPI `deprecated` operations, legacy subscriptions-transport-ws (not supported), Digest legacy (no-qop), Go PEM legacy key format. Migration guides from Thunder/Postman stay.

## Counts
- vitest: 1244 passed (was 1246; −2 migration tests in `test/folder.test.ts`). The 7 unhandled Monaco CancellationError reports also occur at 3daff84.
- tsc, eslint, `npm run smoke` (49 commands): clean.
- Go: `go vet ./...`, `go test ./...` pass. `internal/app/app_test.go` fixtures moved from `api/` to `plainwire/` (they relied on the fallback); `defaultdir_test.go` asserts `api/` is ignored.
- `cli/dist` rebuilt with `cli/scripts/build-dist.sh` (gitignored).

## VSIX
`plainwire-0.1.0.vsix` (40 files, 2.22 MB), sha256 prefix `12bdc8e6b7866e5b`. Isolated install (`/tmp/pw-iso-Qvhw`): installed package.json and dist/extension.js contain neither `plainwire.folder` nor `legacyApiMigrationOffered`; `plainwire.requestsFolder` present.

## Retest
1. Workspace with only `api/` holding requests: no move prompt; Requests view is empty (`plainwire/`). Setting `plainwire.requestsFolder` to `api` shows them.
2. Settings UI: only "Requests Folder" listed, no deprecated "Folder".
3. CLI in that workspace: `plainwire run` → `stat …/plainwire: no such file or directory`; `plainwire run api` runs them.
