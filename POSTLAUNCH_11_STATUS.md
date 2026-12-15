# Post-launch 11 - OpenAPI sync: PASS

## What shipped
- New additive request field `origin` {source: "openapi", op, operationId?, base: per-field 16-hex sha256}. OpenAPI import now writes it (base stamped after secret scrubbing). The Go CLI ignores it (verified by a real `plainwire run` of a file with `origin`).
- src/importers/origin.ts (field hashing), src/importers/sync.ts (syncOpenApi plan/apply, formatSyncPlan).
- Command `plainwire.syncOpenApi` (palette + collection folder context menu): pick collection, pick spec, preview in the Plainwire output, modal "Apply Sync", tree refresh.
- Per-field three-way merge over method, url, params, headers, body, auth, docs. Spec-only change -> taken; both changed -> user kept, conflict reported (base kept so it is reported again); equal -> base advances.
- New operations are added in their tag folder, and removed ones are listed, never deleted. A path renamed in the spec is followed by operationId. Files without `origin` are left alone.

## Safety
- No deletes or renames; writes only inside the collection (assertSafeTarget/safeWriteFile, new files with `wx`); symlinks not followed.
- Literal secrets go to `.env` as {{VARS}} like import. The spec is parsed with the importer's safe loader (no external $ref). The input result is not mutated.

## Evidence
- test/openapi-sync.test.ts: 5 tests:
  - origin stamping and round trip;
  - an unchanged spec writes nothing;
  - the mixed update/conflict/add scenario, where the preview equals the apply, user name/expect/mock/docs survive, conflicts recur until resolved and then clear;
  - removed operations are kept, a rename is followed by operationId, untracked files are left alone, and the report has no em dashes;
  - secrets are moved to .env, and a target outside the workspace is refused.
- Full suite: 40 files, 651 tests passed. tsc and eslint are clean. `npm run smoke` is OK. Go: `go vet` and `go test -count=1 ./...` all ok.
- VSIX: 35 files, 663.11 KB (679020 bytes, +3 KB). Isolated install at /tmp/pw-iso15: shuraim.plainwire@0.1.0; the installed package.json has syncOpenApi and the bundle has the Apply Sync flow.

## Dependencies
- None new (node:crypto for hashes; importer libraries reused: js-yaml MIT, json-schema-ref-parser MIT, openapi-sampler MIT).

## Model split
- Opus 5.5 solo, no subagents.

## Gaps
- Environments/servers are not synced. There is no per-conflict "take spec" button, no CLI sync, and the spec path is not remembered.
- Collections imported before this release have no `origin`; they must be re-imported once.
- GUI not clicked through by a human (TODO entry).
