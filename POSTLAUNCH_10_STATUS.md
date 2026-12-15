# Post-launch 10 - Mock server: PASS

## What shipped
- `plainwire.startMockServer` / `plainwire.stopMockServer` commands, status bar item `Mock :port`, "Plainwire Mock" output channel.
- Sources: a request folder (new optional additive `mock` field per request: status 100-599, headers, body, delayMs 0-10000; Settings tab editor) or an OpenAPI 3.0/3.1 file (examples, schema example/default/enum, else openapi-sampler sample; header examples; `Prefer: code=`; base-path mount).
- Matching: literal beats parameter, 405 with Allow, HEAD falls back to GET, 404 JSON route list.
- Code: src/mock/routes.ts, src/mock/server.ts, schema.ts parseMock, openapi.ts loadOpenApiSpec (shared with importer), extension.ts, media/editor.js.

## Security
- Binds 127.0.0.1 only; no file serving, no proxying; 1 MB request body cap (413).
- CORS only for loopback origins; logs carry method/path/status/route only, never headers or bodies.
- OpenAPI parsing is the importer's: YAML safe schema, internal $ref only, no network/file fetch.

## Evidence
- vitest: 39 files, 646 tests passed (7 new in test/mock.test.ts: route building, matching precedence, 405/HEAD, Prefer, real server on port 0 with CORS/413/delay/404, OpenAPI samples, schema round trip).
- tsc, eslint clean; `npm run smoke` OK; Go `go vet` + `go test -count=1 ./...` all ok (CLI unchanged).
- VSIX: 35 files, 660.16 KB (676004 bytes). Installed in isolation at /tmp/pw-iso14: `shuraim.plainwire@0.1.0`, the installed package.json lists startMockServer and dist/extension.js contains the mock server.

## Dependencies
- None new. Reused: openapi-sampler (MIT), @apidevtools/json-schema-ref-parser (MIT), js-yaml (MIT); node:http built in. Bundle impact: only new source code.

## Model split
- Opus 5.5 solo, no subagents.

## Gaps
- No response templating, one example per request file, no request validation against the schema, no CLI `plainwire mock`, no auto-reload on change.
- GUI not clicked through by a human (TODO entry added).
