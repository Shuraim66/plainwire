# Stream cursor + Postman export URL fixes (2026-12-18)

Base 983ce0a. Commits: 0bed19d (stream_read cursor), c7afe5d (Postman export URLs). Nothing pushed or published.

## 1. MCP stream_read cursor
- Cause: `take()` set the session cursor to any `after` value, even one past the last event. Later events were treated as already read: `unread` was 0 and `stream_close` returned none of them.
- Fix (`src/mcp/streams.ts`): an out-of-range `after` is clamped to the last seq and never moves the cursor. The result has `cursorClamped { requested, lastSeq, unread, hint }`, and `nextCursor` is the last seq. A wait with a far cursor wakes on the next new event. `stream_close` returns `unread` and, when over the cap, `unreadTruncated`.
- Test (`test/mcp-streams.test.ts`, "cursor past the last event is clamped"): fails on the old code, passes now.

## 2. Postman export URL loss
- Reproduced with the exported Fleetlery collection: every `request.url` was `{ raw }` only, so Postman showed an empty URL.
- Fix (`src/exporters/export.ts`): `protocol`, `host` (a `{{var}}` stays one element, DNS names split on dots, IPv6 kept), `port` (also `{{port}}`), `path` (split on `/` outside `{{...}}`), `query` (in-URL and table, disabled kept), `hash`, `variable` (`:id`).
- Re-exporting the real Fleetlery request files (all 9 requests): each one gets `host ["{{baseUrl}}"]` and its path segments.
- Importer: a `#fragment` is no longer dropped when the query is split off. This bug predates this change.
- Audit: OpenAPI export now turns in-URL query into query parameters. The .http export was already correct (test added).
- Tests (`test/exporters.test.ts`): Fleetlery-style export, a check of the v2.1 url object shape (types, and host/path/query/hash rebuild to `raw`), round trip through our importer with and without `raw`, pmUrlParts edge cases, and the OpenAPI/.http URL audit.

## Counts
- vitest: 92 files, 1208 tests passed (4 new). `tsc --noEmit` and eslint are clean.

## VSIX and isolated install
- `plainwire-0.1.0.vsix`, 40 files, 2.22 MB.
- `code --user-data-dir /tmp/pw-iso-Sivy/ud --extensions-dir /tmp/pw-iso-Sivy/ext --install-extension plainwire-0.1.0.vsix` → `shuraim.plainwire@0.1.0`. `dist/mcp.js` contains `cursorClamped` and `unreadTruncated`; `dist/extension.js` contains the new URL splitter and the importer's fragment handling.

## Retest
1. MCP: open_stream on a WebSocket request, then `stream_read { after: 99999 }` → no events and `cursorClamped`. Then stream_send, `stream_read` with no `after` → the echo comes back. `stream_close` → `unread` matches `unreadEvents`.
2. Export Fleetlery Management as Postman, then import it into Postman. Every request shows `{{baseUrl}}/...` with path variables and disabled query params.
