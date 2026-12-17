# CLI load testing (`plainwire load`)

Post-launch 9 (CLI), extension panel added in GUI pass 2. A quick check of how an API you own behaves under modest load, not a stress-testing platform.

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
- HTTP errors and their rate (`errors`, `errorRate`);
- failed checks and their rate (`failedChecks`, `failedCheckRate`);
- latency in ms: min, mean, p50, p95, p99 and max (nearest-rank over every request, exact, not sampled);
- the status-code distribution;
- the five most frequent failure reasons (masked like `run` output).

A request that would fail in `plainwire run` is counted in exactly one of two buckets:
- **HTTP error**: a network error, a request that was not sent, or a status other than expected (`expect.status`, else 2xx).
- **Failed check**: the status was as expected, but an assertion, capture or script test failed. A run where every response is a 200 but a script test fails shows 0% HTTP errors and 100% failed checks, not a 100% error rate.

The per-request table has both rates, and each top failure reason says which kind it is (extension panel). Progress goes to stderr every 5 seconds. Exit code 0 means no HTTP errors and no failed checks, 1 means either of them or no requests, 2 means a usage error or a refused target.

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
  - `--vus` 1 to 1000 (above 100: a high-load warning on stderr; the extension asks for a confirmation even for loopback);
  - `--duration` 1s to 10m;
  - `--rps` 0 (no cap) to 1000;
  - at most 1,000,000 requests per test.
- Secrets are masked as in `plainwire run`. No telemetry, no account, and nothing is written except the report you ask for.

## Flags

| Flag | Default | |
| --- | --- | --- |
| `--vus n` | 1 | Virtual users, or peak VUs for spike/peak (1 to 1000) |
| `--profile p` | fixed | `fixed`, `ramp`, `spike` or `peak` (see Profiles) |
| `--ramp-up d` / `--ramp-down d` | 0 | ramp profile: time from 0 to `--vus`, and back to 0 |
| `--base-vus n` | vus/10 | spike/peak profile: baseline VUs |
| `--iterations n` | | fixed profile: run n iterations (loops over all requests, all VUs) instead of a duration; `--duration` is then the time limit |
| `--think-time d` | 0 | pause after each iteration, per VU (max 1m) |
| `--threshold-p95 ms` | | fail (exit 1) when p95 latency is above this |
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

## In the extension: Load Test panel

Right-click a folder or request in the Requests view, **Load Test...** (or run **Plainwire: Load Test...** and pick one).

- Form: **Virtual users**, **Duration (s)**, **Rate cap (req/s)**, with the same limits as the CLI. Invalid values are shown and Start is disabled.
- **Host gate:** loopback origins run directly. Any other origin needs a modal confirmation that lists the origins, VUs, duration and rate ("I own or may load-test these hosts"). It is the same rule as the CLI's interactive prompt. The confirmation is asked for on every run and never stored. The run is then pinned to exactly those origins.
- **Live chart** (a canvas, no chart library), one point per second: VUs, req/s (left axis), latency p50 and p95 in ms (right axis), HTTP error rate (dashed, 0 to 100%) and failed-check rate (dotted, 0 to 100%).
- **Summary cards:** total requests, req/s, average response, HTTP error rate, failed-check rate and p95. Below them are the per-request table (HTTP error % and failed check % per request), the status-code counts and the top 5 failure reasons with their kind (masked).
- **History:** finished runs are saved in VS Code workspace storage (not the repo), newest 50. Click a row (or focus it and press Enter) to reopen that run in the panel: summary cards, the chart (up to 300 points; longer runs are thinned evenly, the last point is exact), the per-request table, status counts and top failure reasons. **Back to current run** returns. The newest 20 runs keep this detail; older runs, and runs saved before this version, keep only the summary row and open with their cards and a note. Tick up to 4 rows to compare them side by side. Saved data is masked like the panel.
- **Stop** ends the test early. Requests in flight finish and are counted. Closing the panel also stops it.
- It uses the active environment's variables (`.env.<env>`, `environments.json`, `.env`). Captured values chain within one loop, and every loop starts fresh.

### WebSocket load test

Open a single **WebSocket** request and click **Load Test** (or right-click it in the Requests view). Virtual users are **connections**:

- **Profiles:** the same fixed, ramp up, spike and peak profiles, worded as connections. A connection is opened while the profile's target is above its number and closed with code 1000 when the target drops below it. Connections are opened at most 100 a second.
- **Send interval (ms):** each open connection sends the **message template** every interval (10 to 60000 ms). The template is prefilled with the request's saved message (else `{"type":"ping","id":"{{$uuid}}"}`) and supports environment `{{vars}}`, `{{$uuid}}`, `{{$timestamp}}`, `{{$randomInt}}`, `{{$vu}}` (connection number) and `{{$iteration}}` (message number on that connection), fresh per message. An empty template connects only. Templates are at most 64 KB.
- **Expect echo (optional):** a received message that equals or contains a message this connection sent (and is still waiting) is its echo. Latency is the time from send to echo, and a message with no echo within the echo timeout (default 5000 ms) is an error. With echo off, latency is the connect (handshake) time.
- **Cards:** connections (opened, peak), messages sent, messages received, msg/s sent / received, errors (failed connects, failed sends, echo timeouts), disconnects (closed by the server or network, not by the test), and echo or connect p95. The p95 threshold gates on the same latency.
- **Chart:** connections, sent msg/s, received msg/s, the latency metric you pick, and the error rate. Hover for values.
- **Details:** connect-time and echo-latency percentiles, counts of close codes and failed connects, and the top 5 error reasons (masked).
- **History and Compare** work the same way. WebSocket rows say "WebSocket" and Compare adds kind, received and disconnects. Requests and req/s there are messages sent and msg/s.
- **Host gate and caps:** loopback runs directly; any other host needs the modal confirmation, and more than 100 connections always asks. Caps: 1000 connections, 10 minutes, 1000 msg/s in total (the **Message rate cap** can set lower; sends over the cap are skipped and counted), 1,000,000 messages. The confirmation warns when connections times the interval would exceed the cap.
- **Stop** (or closing the panel) closes every connection cleanly with code 1000.
- Auth, headers and subprotocols come from the request (same preparation as Connect). Client certificates are not supported for WebSocket load. Redirects are not followed.
- **Not supported:** Socket.IO, SSE and gRPC load tests. A folder load test runs only its HTTP requests and skips streaming requests.

### Shared with the CLI, and what differs

The caps, config validation and its messages, the loopback rule and the nearest-rank percentile are the same. Both sides are tested against the same golden cases in `test/fixtures/parity/load.json` (`test/load.test.ts` and `cli/internal/load/parity_test.go`). The caps are `src/load/caps.ts` in the extension and `cli/internal/load` in the CLI.

The run loop is a TypeScript port (`src/load/engine.ts`). The Go engine cannot run inside the extension without shipping the CLI binaries (several MB per platform). Known differences:

| | CLI | Extension |
| --- | --- | --- |
| HTTP client | Go `net/http` | Node `fetch` via the collection runner (same as Send) |
| Rate cap | `golang.org/x/time/rate`, burst 1 | own scheduler, one slot every 1/rps s (burst 1) |
| Redirects | followed only to pinned origins | **not followed** (a 3xx is the result) |
| Non-loopback hosts | `--allow-host` or typing `yes` | modal confirmation per run |
| Progress | stderr every 5 s | chart and cards every 1 s |
| Report output | table or JSON, `--output` | panel only, no file written |
| User-Agent | `plainwire-cli/<v> (load)` | `Plainwire/<v>` |

## Profiles (CLI and extension, shared golden cases in test/fixtures/parity/load.json)

The target VU count moves linearly between stages (k6 style). A VU above the current target finishes its iteration and waits.

| Profile | Stages |
| --- | --- |
| Fixed | `--vus` for `--duration` (or `--iterations`) |
| Ramp up | 0 to `--vus` over `--ramp-up`, hold for `--duration`, down to 0 over `--ramp-down` (total 1s to 10m) |
| Spike | base for 20% of `--duration`, jump to `--vus` in 5%, hold 20%, drop to base in 5%, base for 50% |
| Peak | base to `--vus` over 30%, hold 40%, back to base over 30% |

`--threshold-p95` adds a PASS/FAIL verdict: PASS when requests completed and p95 <= the threshold. A FAIL exits 1, like errors. The extension shows the same verdict and a per-request table (total, req/s, avg, min, max, 90th, error %). The chart has a latency metric dropdown (Avg, Min, Max, 99th, 95th, 90th) and updates every second.

Dynamic variables in a load run: `{{$vu}}` is the VU number (1-based) and `{{$iteration}}` the iteration of that VU (1-based); `{{$uuid}}` is new for every request, so an `Idempotency-Key: {{$uuid}}` header really sends distinct keys. See docs/VARIABLES.md.

Caps are unchanged apart from VUs: 10 minutes, 1000 req/s, 1,000,000 requests.
