# Plainwire TODO

## Product (after launch)
- [ ] **Load testing for the CLI** (`plainwire load`) - Pro candidate, after launch.
  - Virtual users (VUs) and duration flags.
  - Report rps, error rate, latency p50/p95/p99.
  - Reuse host-confirmation / host pinning; hard caps on VUs, rps and duration; print a clear warning before generating load (only against hosts you own).
- [ ] Import preview step (dry-run plan: files, conflicts, warnings before writing).
- [ ] OAuth2 authorization code flow (with PKCE). Needs a redirect handling design in VS Code (URI handler or loopback server) - post-launch.
- [ ] Assertions: JSONPath wildcards/filters, numeric comparisons (greater/less than), regex match - only if asked for.
- [ ] Multipart file fields (and file body type).
- [ ] Response JSONPath filter.
- [ ] Timing waterfall (DNS, TLS, TTFB, download) - needs real timing data from the HTTP layer first; today only total time exists.

## Validation
- [ ] GUI screenshots for README (needs a display; placeholder section removed until they exist).
- [ ] Manual GUI check of launch polish 1: Send-anyway modal, Copy as cURL button, guided environment creation.
- [ ] CLI: plain-language network error headlines (extension has them; CLI still prints Go error text).
- [ ] macOS / Windows binary smoke tests for the CLI.

## Release (Shuraim)
- [ ] Publisher accounts (VS Code Marketplace, Open VSX).
- [ ] GitHub repo + push.
- [ ] Paddle setup.
- [ ] Homebrew / Scoop packages after first release.
