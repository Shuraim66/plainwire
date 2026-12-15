# Post-launch 7 - GraphQL schema explorer and autocomplete: status

Result: PASS for the code, automated tests, a runtime check of the webview bundle, docs and VSIX. The manual GUI check is still open (TODO, Validation).

## Delivered

- `src/graphql/introspect.ts` (extension side):
  - The introspection request is the request itself with the body replaced by graphql-js `getIntrospectionQuery` (descriptions, deprecated input values), with expect/capture dropped.
  - Response checks with clear errors (GraphQL errors / introspection disabled, not JSON, no `__schema`, over 5 MB, transport).
  - A bounded session `SchemaCache` (20 URLs, memory only).
- `EditorPanel.fetchSchema`: the same unresolved-variable prompt, host confirmation and outside-workspace file confirmation as Send, then `executeRequest`. So headers, auth (OAuth2, SigV4, Digest), cookies, client cert and settings all apply, and the response is redacted. `graphqlSchemaCached` replies from the cache without network.
- `src/webview/gqlSchema.ts` (webview, pure): load schema, root fields, type details, stats, search, click-to-insert snippets, `{{var}}`-tolerant validation.
- `src/webview/bodyEditor.ts`:
  - GraphQL mode built from cm6-graphql's language support, state and completion, plus Plainwire's own linter.
  - `setSchema`, `insertAtCursor`, `getText`.
  - Tooltip and lint colours themed from VS Code variables.
- `media/editor.js`:
  - Fetch/Refresh schema button with a status line, and an Explorer toggle.
  - Explorer: roots with fields, arguments and types; type pages; back; search (keeps focus); deprecations and descriptions.
  - Everything rendered through `h()` text nodes (schema text is untrusted). The CSP is unchanged.
  - The schema resets when the URL or file changes.

## Evidence

- `tsc --noEmit`, `npm run lint`: clean. `npm run smoke`: SMOKE OK.
- `npx vitest run`: 37 files, 632 tests passed (was 624). New `test/graphql-schema.test.ts` (8 tests), built on a real schema served by graphql-js:
  - Both introspection shapes load and garbage is rejected.
  - Root fields, args with defaults, interfaces, unions, enums with deprecation, input fields, stats and search order.
  - Generated whole-operation snippets validate against the schema.
  - Validation positions are correct, `{{petId}}` is tolerated, and syntax errors are reported.
  - The introspection request keeps URL, headers, auth and settings, drops expect/capture, and does not mutate its input.
  - Response parsing covers success, disabled introspection, HTML, truncation, transport error and missing `__schema`.
  - End to end against a local GraphQL HTTP server with bearer `{{T}}`: the server got the token, the schema loads into the explorer helpers, and the token is masked in the result.
  - The cache is bounded.
- Runtime check of the real `dist/bodyEditor.js` in jsdom (jsdom installed with `--no-save` and pruned afterwards; the script is in /tmp, not committed):
  - A GraphQL editor with a schema is created, and a field is inserted via the explorer snippet: `query Pet($id: ID!) { pet(id: $id) { id name } }`. It validates clean.
  - `setSchema` clear/set works, and one completion source is registered.
  - Completion inside `{ pet(id: 1) { n` returns `name,__typename`.
  - The JSON editor still builds.
- `cd cli && go test -count=1 ./...`: 10 packages ok (no CLI change).
- VSIX: 642.94 KB (658367 bytes), 35 files (was 560.3 KB). Installed into an isolated profile (`/tmp/pw-iso12`); `--list-extensions` shows shuraim.plainwire@0.1.0. The installed extension contains the introspection code, and the installed webview bundle contains the autocomplete UI.

## Dependency choices

Prior art checked: GraphiQL (graphql/graphiql monorepo) is too heavy for our webview (React). Its `cm6-graphql` package is the maintained CodeMirror 6 binding, so it was used instead of hand-rolled completion.

| Library | Version | License | Role |
| --- | --- | --- | --- |
| graphql | 16.15.0 | MIT | Introspection query, client schema, validation (16 chosen over 17.1 for graphql-language-service compatibility) |
| cm6-graphql | 1.0.0 | MIT | CodeMirror 6 GraphQL language and completion |
| graphql-language-service | 6.0.2 | MIT | Completion engine (indirect) |
| vscode-languageserver-types | 3.18.6 | MIT | indirect |
| debounce-promise | 3.1.2 | MIT | indirect |
| @codemirror/autocomplete | 6.20.4 | MIT | Completion UI (was already present indirectly via lang-xml) |
| @codemirror/lint | 6.9.8 | MIT | Lint UI |

Size:
- Webview bundle: 346767 to 624297 bytes minified (114 KB to 194 KB gzip).
- VSIX: +83 KB.
- The extension host bundle imports only `graphql/utilities/getIntrospectionQuery`.
- One bundle on purpose: a second lazily loaded bundle would carry a second copy of `@codemirror/state`, which breaks CodeMirror.

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- No GUI check (no display). Not run against a public GraphQL server (local graphql-js server only). Listed in TODO.
- No schema from a local file, no variables JSON autocomplete, no hover docs, no CLI schema fetch.
- The webview bundle is parsed for every request panel, GraphQL or not (about 280 KB more JS).
