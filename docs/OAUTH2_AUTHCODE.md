# OAuth2 authorization code + PKCE (request format v1, additive)

`auth.grant: "authorization_code"` adds these fields to the OAuth2 auth object. Key order: `type`, `grant`, `authUrl`, `tokenUrl`, `clientId`, `clientSecret`, `scope`, `audience`, `redirectUri`, `pkce`, `clientAuth`, `extraParams`.

| Field | Rule |
| --- | --- |
| `authUrl` | Authorization endpoint. `{{vars}}` allowed. Must resolve to https (http only for localhost). |
| `redirectUri` | Optional. `^http://(127.0.0.1\|localhost\|[::1]):<port>(/path)?$`. When absent: `http://127.0.0.1:<random free port>/callback`. |
| `pkce` | Optional boolean, default `true` (S256). Only `false` is written. |
| `clientSecret` | May be empty (public client). |

Older builds reject `"grant": "authorization_code"` with `unsupported oauth2 grant`. That is the intended safe failure: the request is never sent unauthenticated.

## Flow (extension)

1. Host confirmation covers the request host, the sign-in host and the token host (variable names only).
2. Token lookup order:
   1. the in-memory session cache (keyed by SHA-256 of the resolved settings);
   2. the stored refresh token (`grant_type=refresh_token`; if it is rejected, it is deleted);
   3. browser sign-in.
3. Sign-in steps:
   1. Listen on 127.0.0.1 (or ::1) for the redirect.
   2. Create `state` (32 random bytes, base64url) and a PKCE verifier (32 random bytes, base64url, 43 characters), with challenge `BASE64URL(SHA256(verifier))`.
   3. Open `authUrl?response_type=code&client_id&redirect_uri&scope&audience&state&code_challenge&code_challenge_method=S256` plus `extraParams` with `vscode.env.openExternal`.
   4. Wait up to 5 minutes for the callback.
4. The callback server accepts only `GET <redirect path>` with a matching `state` (constant-time compare). A mismatched state gets a 400 and is ignored; the flow keeps waiting. `error=...` ends the flow with `oauth2 authorization failed (<code>)`; the code is shown only if it is a plain token. The response page is static text with `Content-Security-Policy: default-src 'none'`, `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. The server is closed afterwards.
5. Code exchange: `grant_type=authorization_code&code&redirect_uri&code_verifier`.
   - Client authentication is HTTP Basic (`clientAuth: basic`) or body fields (`clientAuth: body`).
   - With an empty secret, only `client_id` goes in the body.
   - The request goes through Plainwire's own sender: TLS verification on, no redirects, size cap.
6. Tokens:
   - The access token goes to the session cache. It is refreshed when it expires, and once after a 401.
   - The refresh token goes to VS Code SecretStorage (`plainwire.oauth2.refresh.<hash>`).
   - The code, verifier, client secret, Basic credentials, access token and refresh token are all registered with the redactor before anything is shown.

## CLI

The CLI parses the grant (with the same validation messages) and fails the request with `oauth2 authorization code needs a browser sign-in, which the CLI cannot do (not sent)`. A device-code grant would make CLI sign-in possible; it is listed in TODO.md.

## Libraries

None. PKCE and `state` use `node:crypto` (`randomBytes`, SHA-256). The flow is two HTTP exchanges, and token requests must go through Plainwire's sender for TLS, redirect, host and masking rules. `oauth4webapi` (MIT) was considered; it was not used because it sends token requests with its own fetch.
