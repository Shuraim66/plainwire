# README screenshots - status (2026-12-18)

- Copied 6 PNGs from the incoming folder to `images/` (01-editor-response, 02-graphql-builder, 03-load-chart, 04-websocket-stream, 05-grpc-bidi, 06-mcp-setup).
- README: the placeholder SCREENSHOTS comment is replaced by the hero editor/response image right under the intro. A new `## Screenshots` section (before Install) shows GraphQL, load test, WebSocket, gRPC bidi and MCP setup, each with a caption and descriptive alt text.
- All image URLs are absolute: `https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/<file>`. They only resolve once `images/` is pushed to `main` on GitHub.
- `images/` is not shipped in the VSIX (`.vscodeignore` allowlist), so the package stays small. The Marketplace page loads the images from GitHub.
- galleryBanner stays `#1e1e1e` / dark, as set in package.json.
- Checks: typecheck and lint pass. vitest: 1235 passed, 10 skipped, and 1 suite fails (`test/webview-clipboard.test.ts`: beforeAll hook timeout plus unhandled CancellationError). It fails the same way at 8912668 without these changes, so it was already failing.
- VSIX rebuilt: plainwire-0.1.0.vsix (40 files, 2.21 MB).
- Not pushed.
