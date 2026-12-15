# Launch polish 5 - OpenAPI import: status

Result: PASS (code, tests, real-spec validation, docs, VSIX). Manual GUI check of the command/picker still open.

## Scope delivered

- OpenAPI 3.0 and 3.1, JSON or YAML (`src/importers/openapi.ts`), command **Plainwire: Import OpenAPI (3.0 / 3.1)**, Import picker entry, tree "..." menu, empty-state link. "Any supported file(s)" auto-detects OpenAPI (JSON with a top-level `openapi`/`swagger` key, or `.yaml`/`.yml`).
- Operations grouped by first tag (tags order, then first-seen); untagged at the collection root. Multi-tag warned.
- Servers -> environments (`baseUrl`, server variables at defaults, trailing slash trimmed); none -> `http://localhost` with a warning. Path/operation-level servers warned.
- Parameters (path-level merged, op overrides): example / first named example / schema example / default / first enum. Optional without a value -> disabled. Path params without a value stay `{{name}}` (Send names them). Accept/Content-Type/Authorization header params ignored per spec. Cookie params -> Cookie header.
- Body: media example, named example, else openapi-sampler sample (readOnly skipped, depth capped, circular refs terminated). JSON incl. `+json` (Content-Type kept), urlencoded, multipart (binary props -> file fields, warned), XML, text, other -> file body (warned).
- Security: http basic/bearer, apiKey header/query/cookie, OAuth2 client credentials -> auth with `{{UPPER_SNAKE}}` placeholders; other OAuth2 flows and OpenID Connect -> bearer placeholder + warning; `security: []` -> none; alternatives warned (first used). Placeholder names go to `.env` as commented `# NAME=` lines (new `dotenvHints` on ImportResult, `appendDotenvHints` in the writer): never real values, never `NAME=''` (which would silently send an empty secret), existing keys/hints never duplicated, report line "Fill in before sending".
- Warnings: callbacks, response links, webhooks, TRACE, extra content types, oneOf/anyOf/discriminator/complex allOf/not samples, external `$ref`s, externalValue examples.
- Refusals: Swagger 2.0 (convert first), non-OpenAPI YAML, invalid JSON/YAML, files over 20 MB.
- No sync (one-shot; re-import lands in `name-2/`).

## Security

- External `$ref`s are never resolved: `resolve: { external: false, file: false, http: false }`. Tests prove 0 hits on a local HTTP server referenced by `$ref`, and no content from a sibling file referenced by `./secret.json`.
- js-yaml 5 `load` uses the safe default schema; a `!!js/function` tag is rejected (test).
- Writer path safety unchanged (`assertSafeTarget` / `safeWriteFile`).

## Evidence

- `npm run typecheck`, `npm run lint`: clean. `npm run smoke`: SMOKE OK (commands registered == contributed).
- `npx vitest run`: 30 files, 531 tests passed (+17 in test/openapi.test.ts: 3.0 YAML petstore fixture, 3.1 JSON edge-case fixture, Swagger 2 refusal, YAML tag safety, no network/file `$ref` fetch, writer `.env` hints + idempotence, schema round-trip of every imported request, non-OpenAPI JSON still routed to old importers).
- `cd cli && go test -count=1 ./...`: all packages ok (CLI has no import command; nothing to mirror).
- Real specs (local validation only, not committed: OAI learn.openapis.org examples are CC-BY-4.0, outside the MIT/Apache/BSD fixture rule; commit e2a7747e4483): v3.0 petstore 3/3 ops, petstore-expanded 4/4, api-with-examples 2/2, callback-example 1/1 (+callback warning), link-example 6/6 (+4 link warnings), uspto 3/3 (server `{scheme}` default resolved), v3.1 webhook-example 0 ops + webhook warning + "no operations" skip. Every imported request schema-valid.

## Dependency choices

| Library | Version | License | Use | Bundle (minified) |
| --- | --- | --- | --- | --- |
| js-yaml | 5.6.0 | MIT | YAML parse (safe schema) | 46.8 KB |
| @apidevtools/json-schema-ref-parser | 16.1.1 | MIT | internal `$ref` dereference, external off | 57.9 KB |
| openapi-sampler | 1.7.12 | MIT | schema -> sample body (Redoc's sampler) | 42.3 KB (its fast-xml-parser dep, MIT, tree-shaken out) |

Transitive: argparse (Python-2.0) is a js-yaml dependency used only by its CLI; not imported by the library and not in the bundle. All other transitives MIT. Considered and not chosen: @apidevtools/swagger-parser / @readme/openapi-parser (MIT, add ajv + full JSON schemas for validation, much larger; structural problems are reported as warnings instead), @scalar/openapi-parser (MIT, larger dependency tree), yaml (ISC, outside the license list). Prior art looked at for mapping conventions only (public docs): Postman's and Insomnia's OpenAPI import behavior; no code copied.

## VSIX

`npm run package` -> 31 files, 288.25 KB (run 4: 235.23 KB). Isolated install (`code --user-data-dir /tmp/pw-iso5/ud --extensions-dir /tmp/pw-iso5/ext`): "successfully installed", `shuraim.plainwire@0.1.0`; installed package.json has `plainwire.importOpenApi`, dist contains the importer. No `.map`, `src/` or `test/` in the package.

## Model split

Opus 5.5 coordinator solo (design, code, tests, validation, docs). No subagents.

## Gaps

- Manual GUI check (command, picker YAML filter, output report) not done (no display).
- Swagger 2.0 not supported; multi-file specs not supported (external refs reported, never followed); no response assertions from `responses`; only the first example per media type; openapi-sampler prints a console warning for unmergeable allOf (the import warning covers it).
- No sync (queue C11).
