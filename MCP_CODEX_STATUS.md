# MCP setup: Codex option

- `Plainwire: Set up MCP` picker now lists Claude Code, Cursor, VS Code (Copilot agent mode) and Codex.
- Codex writes `.codex/config.toml` in the workspace: `[mcp_servers.plainwire]` with `command` (the stable shim) and `args = ["--workspace", <root>]`.
- Merge (`mergeCodexToml`, src/mcp/setup.ts, no TOML dependency): every other line (top-level keys, comments, other servers, profiles) kept verbatim; an existing `[mcp_servers.plainwire]` table and its subtables (e.g. `.env`) replaced in place; otherwise appended. Idempotent. Strings TOML-escaped (Windows paths, quotes). Inline `mcp_servers = {...}` / dotted `mcp_servers.plainwire.*` keys are refused with an error rather than risk a duplicate definition.
- README: picker list, file list, note that Codex reads a project config only for trusted projects (else copy the table to `~/.codex/config.toml`). CHANGELOG 0.1.0 MCP line updated.
- Tests: test/mcp.test.ts Codex case (fresh, merge, replace stale table + subtable, idempotent, escaping, append, inline refusal). typecheck, lint, smoke OK. Full suite: webview-clipboard hook timeout under full-suite load (passes alone) and a gRPC compression test also fail on clean HEAD; not related.
- VSIX repackaged: plainwire-0.1.0.vsix (40 files, 2.21 MB). Not pushed.
