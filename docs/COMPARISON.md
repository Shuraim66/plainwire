# Plainwire vs Thunder Client vs Bruno vs Postman

Dated: 2026-12-15. Competitor products change often. The Plainwire column comes from this repository's code and tests. The competitor columns only make claims that their official pages back up (sources below). Anything I could not confirm from an official source says **"check source"** rather than guessing. **Before publishing, re-check every competitor cell against the linked pages on the day of release.**

| | Plainwire | Thunder Client | Bruno | Postman |
| --- | --- | --- | --- | --- |
| Form | VS Code extension + Go CLI | VS Code extension (+ CLI, check source) | Desktop app + CLI | Desktop / web app + CLI (Newman, Postman CLI) |
| Account needed | No, never | check source | No for the open-source app ([1]) | A Postman account for most features; check source for scratchpad / offline use |
| Where requests live | One plain JSON file per request in your repo | Extension storage by default; saving to the workspace / git sync is a paid feature per third-party reports ([3]), check source | Plain-text `.bru` files in a folder you can commit ([1], [2]) | Postman cloud workspaces; export to JSON |
| Telemetry / network beyond your requests | None | check source | check source | check source |
| Price of the core | Free, file storage never paywalled | Free plan plus paid plans ([4]) | Open-source core free; paid plans exist ([5]) | Free plan (one user since the March 2026 plan change) plus paid plans ([6]) |
| Protocols | HTTP, GraphQL, WebSocket, SSE, Socket.IO, gRPC (unary + server streaming) | check source | check source | HTTP, GraphQL, WebSocket, Socket.IO, gRPC and more, check source |
| Scripting | None by design (declarative assertions + captures) | Yes (scripting reported as paid by third parties), check source | Yes (JavaScript) ([1]) | Yes (JavaScript) |
| Imports | Thunder Client, Postman, OpenAPI 3 (+ re-sync), cURL | check source | check source | Many formats |
| Mock server | Local, 127.0.0.1 only | check source | check source | Cloud mock servers (plan limits apply) |
| Load testing | CLI and extension, capped (1,000 VUs, 10 min, 1000 req/s); Fixed / Ramp up / Spike / Peak profiles, p95 gate | No / check source | check source | Performance testing in the app (plan limits apply), check source |
| Open source | Yes, MIT | No | Core yes; check license file at [2] | No |

## Where Plainwire is weaker today (honest gaps)

- No scripting, so complex pre-request logic from Postman/Thunder/Bruno scripts must be redone with captures and assertions.
- gRPC client/bidirectional streaming, NTLM auth, and CLI support for WebSocket/SSE/gRPC are not done yet (see TODO.md).
- New and unproven: no public user base yet, GUI flows have been tested by code but not yet clicked through by a person on every platform.
- VS Code only (no standalone app).

## Sources

Checked 2026-12-15 through a web search; the pages were not read in full. Third-party pages (marked) are often written by competitors and conflict with each other, so they are only used where marked.

1. Bruno docs, "What is Bruno": https://docs.usebruno.com/v2/introduction/what-is-bruno
2. Bruno repository: https://github.com/usebruno/bruno
3. (third party) Apidog, "Thunder Client Pro paywall": https://apidog.com/blog/thunder-client-pro-paywall-alternatives/
4. Thunder Client pricing: https://www.thunderclient.com/pricing
5. Bruno pricing: https://usebruno.com/pricing
6. Postman plans: https://learning.postman.com/docs/billing/about-plans and https://postman.com/pricing/

No competitor prices are quoted here on purpose: the sources disagree, so link to the official pricing pages instead.
