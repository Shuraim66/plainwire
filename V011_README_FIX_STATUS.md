# v0.1.1 README fix — status

- README Install: "pending first publish" removed; links to Visual Studio Marketplace (`shuraim.plainwire`) and Open VSX (`shuraim/plainwire`).
- Version 0.1.1: package.json, package-lock.json, User-Agent `Plainwire/0.1.1`, MCP server info; CHANGELOG 0.1.1 entry.
- Stale-claim audit: docs/LICENSING.md "No feature is gated in 0.1.0" -> version-neutral. Remaining "release binary once published" notes in docs/MIGRATING_FROM_*.md left as-is (no GitHub release exists yet, so still accurate).
- Tests: 1245/1245 pass; 7 unhandled CancellationError in test/webview-clipboard.test.ts are pre-existing (identical on b1bc644).
- tsc clean. Repackaged plainwire-0.1.1.vsix (40 files, 2.21 MB), readme contains the new links.
- Not pushed, not published.
