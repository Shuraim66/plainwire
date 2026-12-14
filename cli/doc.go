// Package cli holds the end-to-end tests for the plainwire binary. The command
// lives in cmd/plainwire and the implementation in internal/.
//
// Request format v1 pre-launch additions (docs/SCHEMA_PRELAUNCH.md):
//
//   - auth.type "oauth2" (client_credentials, internal/oauth2): tokens are
//     fetched per run, cached in memory only (expires_in - 30 s), refreshed
//     and the request retried once on a 401. The token endpoint is subject to
//     --allow-host, redirects from it are not followed, and the client secret
//     and every access token are masked in all reporters and errors. OAuth2
//     settings with unresolved variables are never sent, even with
//     --allow-unresolved.
//   - expect.maxTimeMs and expect.assertions (internal/assert): evaluated like
//     the extension; failing checks show expected vs received in every
//     reporter (table: one "x" line per failing check; json: "assertions";
//     junit: failure message and text). Values of secret-looking headers and
//     json fields print as <masked>.
//
// Parity goldens in ../test/fixtures/parity are loaded by the assert and
// oauth2 package tests.
package cli
