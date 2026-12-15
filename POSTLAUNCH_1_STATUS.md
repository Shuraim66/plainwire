# Post-launch 1 - Variable chaining (capture): status

Result: PASS (extension + CLI, tests, docs, VSIX). Manual GUI check still open.

## Delivered

- Format: additive `capture` array (`var`, `source` json|header|status, `path`|`name`, `secret`), strict validation with identical TS/Go error messages, stable key order. Spec: docs/CAPTURE.md.
- Evaluation: `src/assert/capture.ts` and `cli/internal/assert/capture.go`. Golden fixture `test/fixtures/parity/captures.json` (4 behaviour cases with 18 captures, 8 invalid inputs) passes in both.
- Extension: captures run on Send and Run Collection through `executeRequest`. The store is per environment per session, memory only (`EnvManager.capturedMap`), first in `varMaps()`, so tooltips, unresolved checks, WS/SSE connects and the host gate all see it. Tests tab "Capture into variables" table (validation note per row, Secret checkbox; textContent only). Capture lines in the response Tests view. **Plainwire: Captured Variables** (masked list, Clear all).
- CLI: per-run `Options.Captured`, resolved before `--var`. Captures evaluated (and secrets registered) before response headers are masked. Bodies are kept when a request has captures (bug found by the chaining test and fixed).
- Masking: secret when marked, or when the var / last JSON key / header name matches the sensitive pattern. Values go to the redactor before any output. Variable tooltips now pass through the session redactor, so a `secret: true` capture with a neutral name is masked there too.
- Failure: a capture that finds nothing fails the request with a named check. Dependents are blocked as unresolved, and nothing is sent.

## Security finding fixed during this item

The host gate skipped URLs whose host was unresolved at run start (`collectUntrusted` continues on `!o.ok`). That was safe while unresolved requests were never sent. With captures, a trusted server's response could fill in `{{next}}` mid-run and steer later requests, with their auth and env values, to an unconfirmed host. Fix: `runCollection` gained `beforeSend(req, maps)`. The extension re-runs `collectUntrusted` with the current maps against trusted plus already-allowed origins, prompts for new ones, and fails the item ("Not sent: ... was not confirmed") if the prompt is declined. Tests: TS `beforeSend` block test (no request sent); Go `TestCaptureHostPolicyStillApplies` (`--allow-host` blocks a captured host).

## Evidence

- `npm run typecheck`, `npm run lint`: clean. `npm run smoke`: SMOKE OK.
- `npx vitest run`: 31 files, 548 tests passed (+17 in test/capture.test.ts: 12 parity incl. invalid, round-trip, 4 local-server chaining tests: chaining with secret masking in every result string, failed capture blocks the dependent request, captured values override file vars, beforeSend host re-check).
- `cd cli && go vet ./... && go test -count=1 ./...`: 10 packages ok (+TestParityCaptures with 12 subtests, TestCaptureChainingAndMasking, TestCaptureFailureBlocksDependent, TestCaptureHostPolicyStillApplies).

## Dependency choices

None added. Reuses the existing restricted JSONPath walker (`walk`, exported from src/assert/evaluate.ts; Go `walk` in the same package) and redactors.

## VSIX

31 files, 291.45 KB. Isolated install (`/tmp/pw-iso6`): successfully installed. The installed package.json has `plainwire.capturedVariables`, the dist has the capture code, and media/editor.js has the capture editor.

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- Manual GUI check not done (no display).
- No regex/body-text capture source, no "save to environment" (deliberately memory-only), no capture from WebSocket/SSE messages.
- The extension's single Send checks hosts with the current maps (captured values included) before sending, as before. The mid-run prompt only applies to Run Collection.
