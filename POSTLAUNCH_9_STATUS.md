# Post-launch 9 - CLI load testing: status

Result: PASS for the code, automated tests (including the race detector), a real-binary run, and docs. CLI only, so the extension and VSIX are unchanged (last VSIX from post-launch 8 still current).

## Delivered

- `plainwire load <file|folder>` (`cli/internal/app/load.go`, `cli/internal/load`):
  - VUs loop the requests in order; captures are fresh per loop.
  - Fixed duration. New sends stop at the deadline; in-flight requests finish and are counted.
  - Optional total `--rps` cap (x/time/rate token bucket, burst 1, shared by all VUs).
  - Exact nearest-rank percentiles over all samples.
  - Report: requests, req/s, errors and error rate, min/mean/p50/p95/p99/max, status distribution, top 5 masked failure reasons, skipped count, request-cap note. Table or JSON, stdout or `--output`.
  - Progress on stderr every 5 seconds. Exit codes 0 / 1 / 2.
- Runner hook `Options.Pace` (called right before each HTTP send) with `ErrStopped` / `Result.Stopped`, so requests cut by the deadline are neither sent nor counted.
- Safety:
  - A loud warning before every test.
  - Host gate: non-loopback origins must be in `--allow-host` or confirmed by typing exactly `yes` on a TTY (stdin and stderr both terminals). Without a TTY they are refused and nothing is sent.
  - The run is then pinned to exactly the target origins (redirects and captured hosts are blocked).
  - Unresolved hosts are refused up front.
  - Hard caps: 100 VUs, 1s to 10m, 1000 req/s, 1,000,000 requests.
  - VUs that cannot reach the network stop instead of spinning.
  - Streaming requests are skipped.

## Evidence

- `cd cli && go vet ./... && go test -count=1 ./...`: 12 packages ok (new `internal/load`).
  - `internal/load/load_test.go`:
    - Percentiles and caps.
    - 4 VUs, 2s, 50 req/s gives 80 to 110 requests and achieved req/s at most 56. Every admitted request is counted exactly once (server hits = requests). Server 500s every 10th request: errors = 500 count, top reason matches. Latency is ordered min <= p50 <= p95 <= p99 <= max.
    - Refused connections keep being measured (all errors, status "error").
    - An unresolved URL with 3 VUs for 5s ends in under 2s with 3 requests (no spin).
    - A redirect to another origin is blocked by the pinned policy.
  - `internal/app/load_test.go`:
    - A loopback target needs no prompt; the JSON report with 2 VUs at 30 req/s gives 20 to 35 requests, 0 errors and p99 > 0. The warning is printed and the secret `--var` never appears.
    - Non-loopback: refused without a TTY; `y` aborts; `yes` proceeds (exit 1 on DNS failure of `.invalid`); `--allow-host` needs no prompt.
    - Cap and usage errors exit 2.
    - An unresolved host is refused with zero server hits.
- `go test -race -count=1 ./internal/load/`: ok.
- Real binary (`go build ./cmd/plainwire`) against `python3 -m http.server` on 127.0.0.1: `plainwire load api --vus 4 --duration 3s --rps 100` gave 300 requests (100.31 req/s), 0 errors, p50 0.28 ms, p95 0.32 ms, p99 0.54 ms, status 200: 300, exit 0.
- TS suite unchanged: 639 passed (no extension change).

## Dependency choices

| Library | Version | License | Why |
| --- | --- | --- | --- |
| golang.org/x/time/rate | 0.16.0 | BSD-3-Clause | Standard Go token-bucket limiter |
| golang.org/x/term | 0.49.0 | BSD-3-Clause | TTY detection for the confirmation prompt (pulls golang.org/x/sys 0.51.0, BSD-3-Clause) |

k6/vegeta were considered as prior art. Embedding them would add a JS runtime or a large dependency tree for features we cap anyway. The loop reuses Plainwire's own runner, so auth, captures, masking and the host policy behave exactly as in `plainwire run`.

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- No ramp-up stages, per-request breakdown, thresholds or HTML output. No extension UI (TODO).
- Latency includes OAuth2 token fetches when a token expires mid-test (shared cache, fetched once).
- macOS/Windows TTY detection is untested here (Linux only).
