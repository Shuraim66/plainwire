# Send-error banner / button spacing status

Base: 44e7700.

## Items
1. **Stale send-error banner** — `media/editor.js`: `clearSendError()` (refusal-prefix match: `Not sent:`, `Not subscribed:`, `Message not sent:`, `Message is empty.`, `Body is not valid JSON`/`well-formed XML`, `Message is not valid JSON`, `No open client stream.`) and `clearSendErrorIfValid(mode, text)`.
   Cleared: on edit once valid (gRPC message, WS/SSE/Socket.IO message, HTTP JSON/XML/text body, GraphQL variables); on every send()/Invoke retry; on a `sent` stream event (gRPC, WS, Socket.IO). Kept: `{{var}}` messages only drop the syntax refusal; valid non-object JSON keeps "must be a JSON object"; text mode only drops "Message is empty."; unrelated banners untouched.
   Protocol audit: gRPC, WebSocket, Socket.IO, SSE (no message refusals), GraphQL subscriptions, HTTP/GraphQL — all covered by the prefixes above.
2. **Button spacing** — `.grpc-stream-btns` had no CSS; now `inline-flex; gap: 4px`. Audit: other button groups (`.row`, `.actionbar`, `.urlbar`, `.docs-tools`, `.tl-tools`, `.prerun-row`, `.net-settings .row`) already have gaps.

## Counts
- vitest: 1239 passed (was 1227; +12 in `test/send-error-banner.test.ts`). 7 unhandled CancellationError reports also occur at 44e7700.
- typecheck, lint: clean.

## VSIX
`plainwire-0.1.0.vsix` (40 files, 2.22 MB), sha256 prefix `e2b53e38f7833352`.

## Retest
1. gRPC unary: message `{"a":1,}` → Invoke → banner. Fix to `{"a":1}` → banner gone while typing; Invoke succeeds.
2. gRPC bidi: Invoke, Send invalid JSON → banner; fix → gone; Send → goes out.
3. Bidi open: Send / End stream / Cancel are visibly spaced.
4. WebSocket JSON mode: same as 1.
