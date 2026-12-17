# GUI test 2026-12-18 fixes

Base 21e9a1b. Commits, one per item:
- `1f21f28`: item 2, load test HTTP errors and failed checks are counted apart (done first because item 1 stores the new fields)
- `0254dbf`: item 1, load History reopens a full run
- `52e7b5b`: item 3, `pw.response.status` is now numeric
- `be7eed8`: item 4, the stream timeline is unmasked in the user's own panel
- this status file

Nothing was pushed or published.

## Counts
| | Baseline | Now |
|---|---|---|
| TS tests | 1157 / 90 files | 1172 / 90 files, all pass |
| Go tests (top level) | 140 | 141, all pass |
| Lint / typecheck / go vet | clean | clean |
| Smoke | OK (48 commands) | OK (48 commands) |

`test/grpc-extras.test.ts` (gzip/deflate) failed once in a full run and passed when run alone, both with and without these changes. It is a timing flake. The next full runs passed.

VSIX: `plainwire-0.1.0.vsix`, 40 files, 2.21 MB. Isolated install worked: `code --user-data-dir /tmp/pw-iso-V9nR/ud --extensions-dir /tmp/pw-iso-V9nR/ext --install-extension plainwire-0.1.0.vsix`, and `--list-extensions` shows `shuraim.plainwire@0.1.0`. The installed `dist/extension.js` contains `failedCheckRate`, `openHistory`, `unmaskIncoming` and the new `pw.response` shape. The installed `media/load.js` contains the history detail and failed-check UI.

## 1. Load History reopens a run
- Clicking a History row, or pressing Enter or Space on it, posts `openHistory`. The panel answers with that run's stored detail and shows it: cards, chart, per-request table, status counts and top errors. A "Saved run: ... | Back to current run" bar appears and the row is highlighted. Ticking the checkbox does not open the row. Rows are disabled while a run is in progress. Deleting the open run closes it.
- Storage (`workspaceState`, key `plainwire.loadHistory`): the list keeps the newest 50 runs. Only the newest 20 keep `detail`, which is the masked report plus samples. Samples are thinned evenly to 300 points (first and last kept, cumulative counters exact). Detail also keeps 100 per-request rows, 50 status codes and 5 top errors. One 10-minute run is well under 200 KB (tested).
- The list message sends summaries only (`hasDetail` flag). Detail is sent when a row is opened.
- Degrading: runs saved by older versions, rows past the newest 20, and stored detail that fails validation all open summary-only. They show cards from the summary (p95 gate PASS/FAIL included) and a note saying the chart and tables were not saved.

## 2. HTTP errors and failed checks counted apart
- `errors`/`errorRate` now mean HTTP or network errors: not sent, a network error, or an unexpected status (`expect.status`, otherwise 2xx).
- `failedChecks`/`failedCheckRate` mean the status was as expected but an assertion, capture or script test failed. `RunResult.statusPassed` (TS) and `Result.StatusPassed` (Go) carry the distinction.
- Panel:
  - cards: "HTTP error rate" and "failed checks"
  - per-request columns: "HTTP error %" and "Failed check %"
  - chart: a separate dotted failed-check line
  - tooltip: both rates
  - top errors: a kind column
  - History and Compare: both columns
- 200 responses with a failing script now show 0% HTTP errors and 100% failed checks. This is tested end to end through the engine and the webview.
- CLI parity: the JSON report has `failedChecks` and `failedCheckRate` (overall and per request). The table has a "failed checks" line and a "check %" column. The exit code is unchanged: 1 when either kind is present.
- The Activity entry for a load run is marked as an error if either kind is present.

## 3. `pw.response.status` is numeric
- `status` is 200, `statusText` is "OK", and `code` is an alias of `status`. This breaks scripts that compared `status` to the reason phrase. CHANGELOG and docs/SCRIPTING.md say so.
- Postman import maps `pm.response.status` to `pw.response.statusText`. Postman export maps `pw.response.status` to `pm.response.code` and `statusText` to `pm.response.status`.
- Error messages: `expected response status 500 to be 201` (the response object is no longer dumped), `expected response to have header "X"`, and `expected 200 to equal "200" (one is a number and the other a string)`.

## 4. Stream timeline unmasked in the user's panel
- `StreamDisplay { unmaskIncoming }` is set only by `src/ui/editorPanel.ts` (`OWN_PANEL`, on 5 sessions). Shown as received:
  - WebSocket: received frames (text, UTF-8 binary, and hexdump), ping/pong payloads, server close reasons, handshake response headers
  - SSE: event name, data, id and response headers
  - Socket.IO: received event and arguments, disconnect reason
  - gRPC: received messages, response metadata and trailers
  - GraphQL-WS: the same as WebSocket
- Outgoing messages (WS Send, Socket.IO Emit, gRPC Invoke and Send) show as typed. `typedMessageMask` masks only the values of secret-named `{{variables}}` that the typed template uses, so literal text equal to a session token is no longer hidden.
- Audit of what stays masked:
  - error events (SSE "not an event stream" bodies and WS refused-upgrade bodies are part of errors)
  - the WS handshake request text (the Authorization header)
  - connect and redirect URLs
  - internal graphql-ws protocol messages
  - the Activity log
  - all MCP stream sessions (`src/mcp/streams.ts` passes no display option; a source-guard test checks that MCP and the runner never mention `unmaskIncoming`, `OWN_PANEL` or `typedMessageMask`)
- Decision left for you: connect URLs and error bodies are still masked. Ask if you want those shown as well.

## GUI retest
1. Load test with a post script `pw.test('x', () => pw.expect(1).to.equal(2))` against a 200 endpoint. The HTTP error rate should be 0.0%, failed checks 100.0%, the dotted line at the top, and the top-errors kind "failed check". Run again against a 500 endpoint: HTTP error rate 100%.
2. Click a History row. You should see the full chart and tables, then "Back to current run". An older run should open summary-only with the note.
3. Post script `pw.test('s', () => pw.expect(pw.response.status).to.equal(200))` and `pw.response.statusText`. Both should pass. `to.have.status(201)` should show `expected response status 200 to be 201`.
4. WebSocket echo server: send a message containing a token you typed. It should show as typed in Sent and Received. Send `{{secretToken}}`: Sent shows `<masked>`, Received shows the echoed value. MCP `stream_read` of the same server should still be masked.
