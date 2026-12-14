# Launch polish 1 - status

Date: 2026-12-15. Not pushed (Scout pushes after Shuraim approves).

## Items

| # | Item | Status | Commit | Evidence |
|---|------|--------|--------|----------|
| 1 | Requests folder `plainwire/`, `plainwire.requestsFolder`, one-time `api/` migration offer, CLI parity | DONE | 8903d8e | earlier run |
| 2 | Labeled import actions always visible in the sidebar menu | DONE | 18e1059 | earlier run |
| 3 | Importer env casing ("Opensearch" -> `.env.opensearch`) | DONE | b77d395 | Go `TestEnvDotenvCaseMatchesImporter`; vitest writer-store asserts no rename warning. The extension already read `.env.<slug>` first; the CLI now does the same (slug first, then the exact name) |
| 4 | Block Send/Run on unresolved vars, explicit "Send anyway", case-mismatch hint | DONE | 7ed451d | `executeRequest` blocks by default (`allowUnresolved` opt-in); runner test updated to the new rule (item fails, nothing sent, message names the var); `unresolvedMessage` test covers the `baseURL`/`baseUrl` hint. The Send-anyway modal is VS Code UI and has no automated test |
| 5 | Plain-language network errors | DONE (extension) | 72f7b87 | `test/network-errors.test.ts`: covers DNS, refused, timeout and TLS mapping, plus a real refused connection on a closed localhost port. The CLI still prints Go error text (in TODO) |
| 6 | Tests tab validation message + empty state | DONE | 3c63cd1 | `media/editor.js` syntax-checked; no webview test harness |
| 7 | Copy as cURL button in editor | DONE | bdd65d9 | Reuses the `plainwire.copyAsCurl` command, which already has tests. Variables stay unresolved, so no secrets reach the clipboard |
| 8 | README rendering check | DONE | 9a24085 | Removed the screenshot placeholder section (no screenshots exist). The two relative links (`docs/SCHEMA_PRELAUNCH.md`, `test/fixtures/real/README.md`) exist. vsce rewrites them to the `repository` URL, so they work only once github.com/shuraim/plainwire is public |
| 9 | Guided environment creation | DONE | 9a7af60 | Steps: name (validated, no duplicates), then base URL, then "Add variables" (cursor on the entry) or "Add secrets" (creates a commented `.env.<slug>`, never overwrites, safe-target checked). No automated test (VS Code UI) |

## Tests

- vitest: 22 files, 374 tests passed (371 at the start of this run).
- Go CLI: 10 packages ok, 73 top-level tests passed.
- `tsc --noEmit` clean.

## Security invariants

No change to CSP, host gate, masking, token storage, TLS or redirects. The TLS error message states that verification stays on and offers no bypass. The unresolved-variable message contains variable names only, never values. "Send anyway" still goes through host confirmation.

## Model split

The coordinator (Opus 5.5) did all work solo under the lean budget rule. No subagents were used.

## Remains

- Manual GUI pass: Send-anyway modal, Copy as cURL button, guided env flow, Tests tab messages.
- CLI plain-language network errors.
- README screenshots (need a display).
