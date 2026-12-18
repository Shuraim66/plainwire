# CHANGELOG release collapse - status (2026-12-18)

Base: 06b9dc8. Docs-only change; no source or test changes.

## Done
- CHANGELOG.md: all "(unreleased)" sections, "## Unreleased", the 0.1.0 DRAFT and "0.1.0 - unreleased" collapsed into one entry, `## 0.1.0 - 2026-12-18`, "Initial release." Feature summary grouped by area (requests/editor, auth, protocols, variables, scripts, running/testing, import/export, MCP, Go CLI, security). No "Fixed:" lines, no internal milestone names, no rename/folder migration history. gRPC listed with all four call types.
- docs audit (milestone labels / "older versions" / "additive" history removed):
  AUTH_SIGV4_DIGEST_MTLS, GRAPHQL, LICENSING, OPENAPI_SYNC, MOCK, SOCKETIO, LOAD, DATA_RUNS (intro lines), GRPC (title "phase 1" dropped), SCHEMA_PRELAUNCH (title, intro, section headings).
- README: grep for unreleased / fixed / previously / no longer / milestone names found nothing to change. Third-party format docs (THUNDER_FORMAT, MIGRATING_*) left as is.

## Verification
- typecheck, lint: clean.
- vitest: 1244/1244 passed. 7 unhandled CancellationError rejections from test/webview-clipboard.test.ts. They also happen at 06b9dc8 without this change, so they were already there.
- Go CLI: go test ./... ok.
- VSIX: plainwire-0.1.0.vsix repackaged (40 files, 2,314,852 bytes), sha256 a5d212dc64caa0c54446d39f1ca6cc9ac16859b53f174357125780db0804a114. It contains extension/changelog.md starting "## 0.1.0 - 2026-12-18". The VSIX is git-ignored.

## Not done
- Nothing pushed. No tag created.
