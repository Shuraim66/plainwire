# Post-launch 8 - Data-driven iterations, parallel runs, HTML reports: status

Result: PASS for the code, automated tests (extension and CLI, including the race detector), docs and VSIX. The manual GUI check is still open (TODO, Validation).

## Delivered

- Data files, with the same contract in TS (`src/runner/data.ts`, csv-parse) and Go (`cli/internal/data`, encoding/csv):
  - CSV with a header row, or a JSON array of objects. Values are converted like JavaScript does.
  - Names are validated; empty, duplicate and `__proto__`-style names are rejected.
  - Limits: 10000 rows, 10 MB.
- Iterations (`src/runner/iterations.ts`, `cli/internal/runner/iterations.go`):
  - The whole collection runs per iteration with that iteration's data row.
  - Captures are fresh per iteration. Rows are reused cyclically. Without data, the collection repeats.
  - Bounded parallel workers (up to 16), with results emitted and returned in iteration order.
  - Parallel iterations get their own in-memory cookie jars.
  - Secret-looking data columns go to the redactor.
  - A single plain run keeps its old behavior: captures still go to the session store, and results stream live.
- The Go `Redactor` is now safe for concurrent use (RWMutex).
- HTML reports (`src/runner/htmlReport.ts`, `cli/internal/report/html.go`):
  - Self-contained, no scripts, CSP `default-src 'none'; style-src 'unsafe-inline'`.
  - Everything escaped (Go: `html/template`).
  - Summary cards with p50/p95, an iteration column, failing checks and TLS warnings.
  - The CLI title is the folder base name (no local path).
- CLI:
  - New flags `--data`, `--iterations`, `--parallel` and `--reporter html`, with usage errors (exit 2) for bad values.
  - Table labels `#n name`. JSON `iteration` per result, plus `iterations` / `parallel` / `dataFile`. JUnit names ` [iteration n]`.
  - Data columns sit just below `--var` in precedence.
- Extension:
  - **Run Collection with Data / Iterations...**: quick pick (data file or repeat), then iterations and parallel input boxes with validation.
  - Host confirmation uses the first row up front. Later rows are re-checked before each send, and prompts are serialized so parallel iterations never stack dialogs.
  - Runner rows are labelled `#n`, and the progress total is requests x iterations.
  - After every run, an **Export HTML Report** button; also the **Plainwire: Export Last Run as HTML Report** command. The report is written only to the path chosen in the save dialog.

## Evidence

- `tsc --noEmit`, `npm run lint`: clean. `npm run smoke`: SMOKE OK (it checks that every contributed command is registered, including the 2 new ones).
- `npx vitest run`: 38 files, 639 tests passed (was 632). New `test/data-runs.test.ts` (7 tests):
  - The shared fixtures (`test/fixtures/data/users.csv` with a BOM, quoted comma/quotes and an empty line; `users.json` with numbers, booleans, null and nested values) equal `expected.json`.
  - 9 bad inputs give clear errors, and the row limit is enforced.
  - Iteration plan bounds.
  - A login + me chain with 2 rows in parallel: peak concurrency 2. Results and emitted rows are in order even though row 2 is slower. Each iteration uses its own captured token. The secret column is masked.
  - Cyclic rows, repeat without data, cancel.
  - The data row overrides base variables, and the single-run shared capture store works.
  - The HTML report is escaped (`<img onerror>`), has no script, has the CSP, meta line, iteration column, p50/p95 and masked values.
- `cd cli && go vet ./... && go test -count=1 ./...`: 11 packages ok (new `internal/data`).
  - `TestFixturesParity` reads the same `test/fixtures/data` files and expected rows as the TS test.
  - Iteration tests mirror the TS ones (order, isolation, peak 2, masking, cyclic rows, Plan bounds).
  - The HTML report test checks escaping, no local path and the p50/p95 values.
  - The CLI end-to-end test (`internal/app/data_test.go`) runs a real local server through the table, JSON (`--iterations 3`) and HTML (`--output`) reporters. The secret column is absent from the HTML, and the `--parallel 17` / `--iterations -1` / missing data file cases exit 2.
- `go test -race -run RunIterations ./internal/runner/`: ok (no data races with parallel iterations).
- An existing app test used `--reporter html` as its example of an unknown reporter. It now uses `xml`; html is a real reporter now.
- VSIX: 655.34 KB (671073 bytes), 35 files. Installed into an isolated profile (`/tmp/pw-iso13`); `--list-extensions` shows shuraim.plainwire@0.1.0. The installed package.json contributes `runFolderWithData`, and the bundle contains the report renderer.

## Dependency choices

| Where | Library | Version | License | Why |
| --- | --- | --- | --- | --- |
| Extension | csv-parse | 7.0.3 | MIT | Maintained RFC 4180 parser (sync API), about 30 KB bundled |
| CLI | encoding/csv, html/template | Go stdlib | BSD-3-Clause | Standard CSV parser and auto-escaping templates |

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- No GUI check (no display). Listed in TODO.
- The extension runner panel has no per-iteration grouping (rows are labelled `#n`), and the report has no charts.
- Parallel iterations share one OAuth2 token cache (by design: same credentials).
- The extension's environment cookie jar is used only for sequential iterations.
