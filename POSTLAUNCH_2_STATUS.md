# Post-launch 2 - OAuth2 authorization code + PKCE: status

Result: PASS for the code, the automated tests against a local fake provider, docs and VSIX. A real-provider sign-in through VS Code's `openExternal` has not been run (needs a display and a provider account). It is listed under Gaps and TODO.

## Delivered

- Format: `grant: "authorization_code"` with `authUrl`, optional loopback `redirectUri`, `pkce` (default true), optional secret. Same validation messages in TS and Go. Spec: docs/OAUTH2_AUTHCODE.md.
- `src/auth/authcode.ts`:
  - Loopback callback server on 127.0.0.1 (::1 if configured), random port by default.
  - 256-bit state, compared in constant time; a mismatched state is ignored and the flow keeps waiting.
  - `error=` handled, with the code shown only if it is a plain token. 5-minute timeout. Abort signal.
  - Static callback page with CSP `default-src 'none'`, no-store, no-referrer; it never reflects input.
  - The authorization URL must be https (http only for localhost).
- `src/auth/oauth2.ts`: PKCE S256 (`node:crypto`), the authorize URL, the code exchange and the refresh request. Client auth is Basic, body, or public (client_id only). The `refresh_token` from token responses is registered with the redactor.
- `executeRequest` token order: memory cache, then the SecretStorage refresh token (deleted if rejected), then browser sign-in. A 401 drops the cached token and retries once. Without `authCode` support (CLI, tests), the request is not sent and the reason is clear.
- Extension:
  - `src/ui/authCodeHost.ts`: SecretStorage refresh store with an index for clear-all, and `openExternal`. Wired into Send and Run Collection.
  - **Clear OAuth2 Tokens** also clears refresh tokens.
  - Editor: grant selector, Authorization URL, Redirect URI (validated, not saved if invalid), PKCE checkbox, flow note.
- Host gate: `collectUntrusted` now lists the sign-in origin ("(OAuth2 sign-in)") as well as the token origin.
- CLI: parses the grant and fails the item "(not sent)" before building anything.

## Evidence

- `npm run typecheck`, `npm run lint`: clean. `npm run smoke`: SMOKE OK.
- `npx vitest run`: 32 files, 556 tests passed. 8 are new in test/authcode.test.ts, all against a local fake provider whose token endpoint verifies the PKCE verifier against the challenge and the redirect URI:
  - schema round-trip, key order and validation;
  - PKCE (RFC 7636 Appendix B vector) and authorize URL parameters;
  - full flow: browser, code exchange with verifier, Basic client auth, everything returned masked (no access token, refresh token, client secret or code), refresh token stored, cached token reused without a browser, new session uses the refresh token without a browser;
  - public client with PKCE off;
  - fixed redirect URI;
  - failures: denied, forged state ignored (the page does not reflect `<script>`/code, the flow times out), no browser support, browser not opened, non-https sign-in URL;
  - a revoked stored refresh token is replaced;
  - host gate origins.
- `cd cli && go vet ./... && go test -count=1 ./...`: 10 packages ok (+TestAuthCodeParsedButNeverSent: the local server saw 0 requests; +TestAuthCodeValidationMessages).

## Dependency choices

None added. `node:crypto` is used for randomBytes and SHA-256. `oauth4webapi` (MIT, panva) was considered and not used: its token requests go through its own fetch, which would bypass Plainwire's sender (TLS setting, no redirects, size cap, host gate, masking). The protocol surface is two form POSTs and one redirect.

## VSIX

31 files, 295.41 KB. Isolated install (`/tmp/pw-iso7`): successfully installed. The dist contains the callback page and the editor contains the grant selector.

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- Not exercised against a real provider through VS Code. `vscode.Uri.parse(url, true)` plus `openExternal` could re-encode some query characters; this needs a manual check (TODO, Validation).
- No device-code grant, so there is no CLI sign-in. No token revocation on clear. No OIDC discovery.
- Run Collection may open the browser mid-run when no token or refresh token exists (by design: the user started the run).
