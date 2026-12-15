# GraphQL schema explorer and autocomplete

Post-launch 7. No file format change: schemas are fetched on demand and kept in memory only.

## Use

1. Set the body type to **GraphQL** and the URL to the GraphQL endpoint.
2. Click **Fetch schema** above the query editor.
3. The query editor now has:
   - syntax highlighting;
   - autocomplete for fields, arguments, types, directives and enum values (as you type, or Ctrl+Space);
   - validation against the schema, shown inline with the error message. `{{variables}}` in the query are tolerated (masked before validation).
4. **Explorer** lists the Query, Mutation and Subscription fields with their arguments and return types.
   - Click a field to insert it at the cursor. In an empty query this inserts a whole operation, with variables for required arguments and a first selection of scalar fields.
   - Click a type to see its fields, input fields, enum values, interfaces or possible types. Deprecations and descriptions are shown.
   - Search filters fields and type names.
5. **Refresh schema** fetches it again (for example after a server change).

## How the schema is fetched

- The standard introspection query (graphql-js `getIntrospectionQuery`, with descriptions and deprecated input values) is POSTed to the request URL.
- The request uses the same headers, auth (including OAuth2, SigV4, Digest), cookies, client certificate and network settings as Send.
- Before sending, Plainwire runs the same checks as Send: the unresolved-variable prompt, host confirmation and confirmation for files outside the workspace.
- The response is redacted like any response, then checked for `data.__schema`. Clear errors are shown when:
  - the server reports GraphQL errors (introspection disabled);
  - the response is not JSON or has no `__schema`;
  - the response is over 5 MB;
  - the network fails.
- The schema is cached per resolved URL for the VS Code session (memory only, at most 20 schemas). Reopening the request reuses it without a network call. Nothing is written to disk.
- Schema names and descriptions are untrusted. The explorer renders them as plain text (no HTML), under the editor's strict CSP.

## Libraries

| Library | Version | License | Role |
| --- | --- | --- | --- |
| graphql (graphql-js) | 16.15.0 | MIT | Introspection query, client schema, validation |
| cm6-graphql | 1.0.0 | MIT | CodeMirror 6 GraphQL language and completion (GraphQL Foundation, graphiql monorepo) |
| graphql-language-service | 6.0.2 | MIT | Completion engine used by cm6-graphql |
| vscode-languageserver-types | 3.18.6 | MIT | Dependency of graphql-language-service |
| debounce-promise | 3.1.2 | MIT | Dependency of graphql-language-service |
| @codemirror/autocomplete | 6.20.4 | MIT | Completion UI |
| @codemirror/lint | 6.9.8 | MIT | Inline validation UI |

cm6-graphql's own lint is not used, because it flags `{{variables}}`. Plainwire's linter masks them first and validates with graphql-js.

All of this is bundled into the webview editor (`dist/bodyEditor.js`, no CDN or runtime fetch). The bundle grows from 347 KB to about 625 KB minified (114 KB to 194 KB gzip). It is one bundle because a second bundle would duplicate `@codemirror/state`, which breaks CodeMirror extensions.

## Not yet

- Loading a schema from a local SDL or introspection JSON file.
- Autocomplete for the variables JSON.
- Hover documentation in the editor.
- Schema-aware assertions.
- Fetching the schema from the CLI.
