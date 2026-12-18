# Data-driven runs, iterations, parallel runs and HTML reports

Data runs need no change to request files.

## Data files

- **CSV**: the first row holds the variable names. Each further row is one iteration.
  - Parsed per RFC 4180 (quotes, embedded commas and newlines).
  - A UTF-8 BOM is stripped and empty lines are skipped.
  - Every row must have the header's column count.
- **JSON**: an array of objects, one per iteration, for example `[{"user": "ada"}, {"user": "bob"}]`. Values become strings:
  - strings as-is;
  - numbers as JavaScript prints them (`1.5`, `1e+21`);
  - booleans as `true` / `false`;
  - `null` as empty;
  - arrays and objects as compact JSON.
- Names must be letters, digits, `_ . $ -`. Empty, duplicate and `__proto__`-style names are errors. At most 10000 rows and 10 MB.
- The extension (csv-parse, MIT) and the CLI (Go `encoding/csv`) are tested against the same fixtures (`test/fixtures/data`) and give the same rows.

## Iterations

- One iteration runs the whole collection in order, using that iteration's data row.
- Values captured with `capture` chain within an iteration only. Every iteration starts with no captured values, so iterations never leak into each other.
- More iterations than rows reuse the rows in order (iteration 3 of a 2-row file uses row 1). Without a data file, the collection simply repeats.
- **Precedence** of data values:
  - extension: captured values > data row > environment and `.env`;
  - CLI: captured > `--var` > data row > `--var-from-env` > `.env.<env>` > `environments.json` > `.env`.
- Data columns with secret-looking names (password, token, key, secret, auth...) are masked in every result and report, like `--var` values.

## Parallel

- Up to 16 iterations at the same time (`--parallel`, or the extension's prompt). Requests inside one iteration still run one after another, so capture chains work.
- Results are always reported in iteration order, whatever finishes first.
- Parallel iterations each get their own in-memory cookie jar (CLI `--cookies`), or none. The extension's per-environment jar is used only when iterations run one at a time.
- Host confirmation (extension) and `--allow-host` (CLI) apply to every request of every iteration. In the extension, a host that only appears in a later data row is confirmed before that request, and prompts never overlap.

## Extension

- **Plainwire: Run Collection with Data / Iterations...** (folder context menu, view menu):
  1. Pick a CSV/JSON file or "repeat N times".
  2. Set the number of iterations.
  3. Set the number to run in parallel.
- Rows in the runner panel are labelled `#n request`.
- When a run finishes, **Export HTML Report** is offered (also as the command **Plainwire: Export Last Run as HTML Report**). The report is written only where you choose in the save dialog.

## CLI

```bash
plainwire run api --env ci --data testdata/users.csv --parallel 4 --reporter html --output reports/run.html
plainwire run api --iterations 10 --reporter json
```

| Flag | |
| --- | --- |
| `--data file` | `.csv` or `.json` data file (relative to the current directory) |
| `--iterations n` | Number of iterations (default: one per data row, or 1). 1 to 10000 |
| `--parallel n` | Iterations at the same time, 1 to 16 (default 1) |
| `--reporter html` | Standalone HTML report (with `--output`, or to stdout) |

- Table rows are labelled `#n name`. JSON results gain `iteration`, and the report gains `iterations`, `parallel` and `dataFile`. JUnit test names get ` [iteration n]`.

## HTML report

- One self-contained file:
  - inline CSS, light and dark;
  - no scripts and no external resources (`Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'`);
  - every value HTML-escaped (the CLI uses Go `html/template`).
- It contains:
  - summary cards (requests, passed, failed, skipped, p50 and p95 time);
  - run details (environment, iterations, parallel, data file base name, duration);
  - one row per request with status / expected status, time, result, reason, TLS warning and failing checks.
- Values come from the already redacted results, so secrets are masked. The CLI report title is the run folder's base name, not the full local path.
