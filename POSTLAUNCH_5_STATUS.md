# Post-launch 5 - Import preview before writing files: status

Result: PASS for the code, automated tests, docs and VSIX. A manual GUI check of the panel is still open (TODO, Validation).

## Delivered

- `writeImport(result, root, apiDir, { dryRun | ops })` (src/importers/writer.ts): all disk effects go through an `ImportOps` object.
  - The real ops create folders and files (never overwriting) and write .env and environments.json safely.
  - `dryImportOps()` writes nothing:
    - It reserves names in memory with the same `uniqueName` / `slugify` rules, starting from what is on disk.
    - It keeps planned .env and environments.json contents in an overlay that later reads see.
    - It still runs `assertSafeTarget` on every target, so the preview refuses the same unsafe paths the import would.
  - A dry run works on a `structuredClone` of the input, so scrubbing secrets and numbering never touch the result that is imported later.
- `planImports(results, ...)` runs several sources through one shared dry-run overlay, exactly like the sequential real import (same renamed folders, environment names and already-present .env keys).
- WriteReport gained:
  - `dryRun`;
  - `renamed` (collection folders and environments renamed to avoid clobbering);
  - `bytes`, the size of the request files.
- Import preview UI (src/ui/importReport.ts, importReportView.ts):
  - The existing report view, in preview mode, with future-tense wording and a Conflicts section.
  - Import / Cancel buttons at the top and bottom.
  - One nonce'd inline script that only posts `import` / `cancel`. The CSP is `default-src 'none'` plus a style source and the script nonce, and all content is HTML-escaped on the extension side.
  - The final report has no script at all (no `script-src`).
  - Closing the panel counts as Cancel.
- `runImport` (src/extension.ts):
  - Plans every source and shows the preview, replacing the old count-only modal.
  - Writes only after Import.
  - Compares planned and actual file lists, and shows a notice in the report if the workspace changed in between.
  - Errors in the plan or the write are shown as error messages, no longer unhandled.
- This applies to every importer (Thunder Client, Postman, OpenAPI, cURL), since they all go through `runImport`.

## Evidence

- `tsc --noEmit`, `npm run lint`: clean. `npm run smoke`: SMOKE OK.
- `npx vitest run`: 35 files, 609 tests passed (up from 602). test/import-preview.test.ts has 7 tests on a workspace with a pre-existing `pets-api/` folder, a `dev` environment and a `.env`:
  - The dry run leaves the whole workspace byte-identical (snapshot), does not mutate its input, plans 4 requests, and reports the renames `pets-api` to `pets-api-2` and `dev` to `dev-2`. No secret value appears in the plan.
  - The plan equals the real `writeImport` report field for field (files, renames, secrets, added keys, fill-in, bytes). Duplicate request names get `list-pets-2.json` in both. Pre-existing files are unchanged.
  - Two sources: the shared plan equals two sequential real imports (`pets-api-3`, `dev-3`, no re-added .env keys).
  - A symlinked target dir is refused by the preview and nothing appears outside.
  - An unparseable environments.json gives the same warning and is never rewritten.
  - Preview HTML: nonce CSP and script, Import/Cancel, Conflicts (2), no secrets, no innerHTML. Report HTML: no script, past tense, escaped notice.
- `cd cli && go vet ./... && go test -count=1 ./...`: 10 packages ok (no CLI change; the CLI has no import command).
- VSIX: 551.91 KB, 35 files. Installed into an isolated profile (`/tmp/pw-iso10`); `--list-extensions` shows shuraim.plainwire@0.1.0.

## Dependency choices

None added. The preview reuses the existing writer and report view, so plan and import cannot drift apart.

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- No GUI check (no display). The manual check is listed in TODO.
- No per-item include/exclude and no target-folder choice in the preview (TODO).
- Request-file contents are not shown, only paths and sizes. Open the files after importing.
