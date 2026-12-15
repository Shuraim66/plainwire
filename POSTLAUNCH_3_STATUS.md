# Post-launch 3 - gRPC phase 1: status

Result: PASS for the code, automated tests against local grpc-js servers, the bundled-runtime check, docs and VSIX. A manual GUI check against a real TLS server is still open (TODO, Validation).

## Delivered

- Format: `protocol: "grpc"`, `grpc { service, method, protoFiles?, importPaths? }`, body json|none, URL `grpc://` / `grpcs://`. Strict validation: names, workspace-relative paths (no `..`, not absolute), body type, and `grpc` only with protocol grpc. TS and Go messages are identical, covered by 7 new cases in `test/fixtures/parity/protocol.json`. Spec: docs/GRPC.md.
- Engine `src/grpc/session.ts` (no vscode import):
  - URL parsing; credentials (insecure / TLS / TLS without verification via grpc-js `rejectUnauthorized: false`); metadata (reserved keys skipped with a warning, `-bin` base64).
  - Proto loading: protobufjs Root; imports resolve only inside the workspace via realpath checks; google well-known types built in.
  - Reflection: v1, then v1alpha on UNIMPLEMENTED (the library rethrows plain errors; the code is parsed from the message).
  - Method lookup and listing; validation warnings for unknown fields (nested), invalid enum names and protobufjs verify errors.
  - `GrpcSession`: unary and server streaming via `makeUnaryRequest` / `makeServerStreamRequest`; timeline events; status with code name, details and masked trailers; cancel; 16 MB limits; retries off.
- Extension:
  - Invoke goes through `connect()`: host gate, unresolved check, `prepareStream` (auth to metadata, secrets registered), then `grpcInvoke`.
  - `grpcDescribe` lists services and methods for the gRPC tab, with the host gate applied before reflection.
  - Libraries are loaded lazily (`import()`), so activation is not slowed.
  - Webview: gRPC in the method picker (scheme flip http/https to grpc/grpcs and back), tabs Message (JSON) / gRPC / Metadata / Auth / Settings, a Load methods table with Use buttons (client and bidi disabled), datalists, an Invoke/Cancel button, and gRPC labels in the timeline status bar. Everything is rendered with `h()` / textContent.
- Host gate: `grpc:` and `grpcs:` are their own origins. `URL.origin` is `"null"` for these schemes, so the origin is built from scheme plus host (otherwise every gRPC host would have collapsed into one "null" origin).
- Runner, CLI, tree, snippets: Run Collection and `plainwire run` report SKIPPED (method `GRPC`) and never connect. Tree badge `RPC`. cURL and snippets refuse gRPC with a clear message.

## Evidence

- `npm run typecheck`, `npm run lint`: clean. `npm run smoke`: SMOKE OK.
- `npx vitest run`: 33 files, 575 tests passed. 12 are in test/grpc.test.ts, against real local grpc-js servers, one with `@grpc/reflection` and one without:
  - format round-trip and validation; URLs and origins; metadata;
  - proto loading with a cross-file import and `google/protobuf/timestamp.proto`; workspace escape refused;
  - validation warnings;
  - reflection listing and schema; the no-reflection server gives a clear error after trying v1 and v1alpha;
  - unary: metadata reached the server; int64 returned as a string and enums by name; the bearer token is masked in the echoed response;
  - error status with details and masked trailers;
  - server streaming 1..3 with a count;
  - client streaming refused with nothing sent; an unreachable host reports UNAVAILABLE or DEADLINE_EXCEEDED;
  - `prepareStream` for grpcs (bearer as metadata, secret registered, scheme error); host gate origins.
- Bundled runtime check: `src/grpc/session.ts` bundled with esbuild into `/tmp/pwgrpc/harness.js`, run from `/tmp` (no node_modules) against a local reflection server. Result: reflect, then a server-streaming call returning `{n:1}`, `{n:2}`, then `status OK (0), 2 message(s)`.
- `cd cli && go vet ./... && go test -count=1 ./...`: 10 packages ok (+TestGrpcSkippedNeverContacted: local server saw 0 requests, Skipped=1, method GRPC; protocol parity cases).

## Dependency choices and size

| Library | Version | License | Minified in bundle |
| --- | --- | --- | --- |
| @grpc/grpc-js | 1.14.7 | Apache-2.0 | 269 KB |
| protobufjs | 8.8.1 | BSD-3-Clause | 140 KB |
| grpc-js-reflection-client | 1.4.3 | MIT | 45 KB |
| google-protobuf (via reflection client) | 4.0.3 | BSD-3-Clause AND Apache-2.0 | 237 KB |
| @grpc/proto-loader (+ its protobufjs 7 copy) | 0.8.1 | Apache-2.0 (protobufjs BSD-3) | 111 KB (+108 KB) |
| lodash (via reflection client) | 4.18.1 | MIT | 73 KB |
| long, @js-sdsl/ordered-map, lodash.camelcase | | Apache-2.0, MIT, MIT | 23 KB |
| @grpc/reflection (dev only, tests) | 1.0.4 | Apache-2.0 | 0 |

yargs (MIT, a proto-loader CLI dependency) is not in the bundle. The VSIX grew from 295 KB to 525 KB (33 files). The reflection client's dependencies are most of the growth. The directive was to use a maintained reflection client rather than write one, so the size was accepted and is recorded here. Also considered: `grpc-reflection-js` (MIT, last release 2023, so unmaintained) and `@grpc/reflection` (server side only).

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- No GUI check (no display). No real TLS server tested: TLS credentials, including verification off, are only exercised through grpc-js options. Manual check listed in TODO.
- Client and bidi streaming, CLI execution (google.golang.org/grpc), assertions or captures on gRPC responses, mTLS and grpc-web are phase 2.
- A duplicate protobufjs v7 (108 KB) comes in through proto-loader. It is never called by Plainwire.
- protobufjs `fromObject` coerces wrong-shaped values instead of throwing, the first time it is used. The editor's validation warnings are the user-facing signal.
