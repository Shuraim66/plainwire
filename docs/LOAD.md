# CLI load testing (`plainwire load`)

Post-launch 9. CLI only. A quick check of how an API you own behaves under modest load, not a stress-testing platform.

```bash
plainwire load api/orders --env staging --allow-host https://staging.example.com --vus 10 --duration 30s --rps 50
```

## What it does

- Each virtual user (VU) runs the requests of the file or folder in order, in a loop, until the duration ends.
- Captured values chain within one loop, and every loop starts fresh.
- `--rps` caps the total request rate across all VUs (token bucket from `golang.org/x/time/rate`, burst 1). Without it, VUs go as fast as responses come back.
- When the time is up, no new request starts. Requests in flight finish with their normal timeout and are counted.
- A VU whose loop reaches the network zero times (unresolved variables, blocked host, only streaming requests) stops instead of spinning.
- WebSocket, SSE, gRPC and Socket.IO requests are not load-tested (reported as skipped).

## Report

The table on stdout (or `--reporter json`, `--output file`) shows:
- VUs, duration and target rate;
- request count and achieved req/s;
- errors and error rate;
- latency in ms: min, mean, p50, p95, p99 and max (nearest-rank over every request, exact, not sampled);
- the status-code distribution;
- the five most frequent failure reasons (masked like `run` output).

A request counts as an error when it would fail in `plainwire run`: a network error, an unexpected status, or a failed assertion.

Progress goes to stderr every 5 seconds. Exit code 0 means no errors, 1 means errors or no requests, 2 means a usage error or a refused target.

## Safety

- A warning is printed before every load test: only against hosts you own or may test.
- **Host gate:** every target origin (after variables resolve) must be:
  - loopback (`localhost`, `127.0.0.0/8`, `::1`);
  - listed with `--allow-host`;
  - or confirmed by typing `yes` at an interactive terminal (the prompt lists the origins, VUs, duration and rate).
  Without a terminal (CI), unlisted origins are refused and nothing is sent.
- The run is then pinned to exactly those origins. A redirect or captured value cannot move load to another host: such requests fail with "not in --allow-host".
- A URL whose host does not resolve (`{{baseUrl}}` missing) is refused before anything is sent.
- **Hard caps** (not configurable above these):
  - `--vus` 1 to 100;
  - `--duration` 1s to 10m;
  - `--rps` 0 (no cap) to 1000;
  - at most 1,000,000 requests per test.
- Secrets are masked as in `plainwire run`. No telemetry, no account, and nothing is written except the report you ask for.

## Flags

| Flag | Default | |
| --- | --- | --- |
| `--vus n` | 1 | Virtual users (1 to 100) |
| `--duration d` | 10s | Test length (1s to 10m) |
| `--rps n` | 0 | Total request-rate cap (0 = none, max 1000) |
| `--allow-host origin` | | Origin allowed to receive load (repeatable). Needed for non-loopback hosts without a terminal |
| `--env`, `--var`, `--var-from-env`, `--root`, `--environments` | | As in `plainwire run` |
| `--timeout d` | 30s | Per-request timeout |
| `--strict-tls`, `--allow-files-outside-root` | | As in `plainwire run` |
| `--reporter` | table | `table` or `json` |
| `--output file` | stdout | Write the report to a file |

## Libraries

- `golang.org/x/time/rate` 0.16.0 (BSD-3-Clause): rate limiting.
- `golang.org/x/term` 0.49.0 (BSD-3-Clause): terminal detection for the confirmation prompt. It pulls in `golang.org/x/sys` (BSD-3-Clause).

Percentiles are computed exactly from all samples (bounded by the request cap), so no histogram library is needed.
