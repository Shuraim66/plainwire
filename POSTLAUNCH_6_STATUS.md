# Post-launch 6 - AWS SigV4, Digest auth, client certificates (mTLS): status

Result: PASS for the code, automated tests (extension and CLI), docs and VSIX. The manual GUI check and checks against real AWS / mTLS servers are still open (TODO, Validation).

## Delivered

- File format (additive, version 1):
  - `auth.type: "awsv4"` (accessKeyId, secretAccessKey, optional sessionToken, region, service)
  - `auth.type: "digest"` (username, password)
  - `settings.clientCert` (cert + key or pfx, optional passphrase, optional extra ca)
  - TS `src/model/schema.ts` and Go `cli/internal/model/request.go` parse and write the same shape. Combination problems (pfx and cert, cert without key) are checked on send, not on parse, so a half-filled form still saves.
- Extension (`src/auth/sign.ts`, `src/auth/execute.ts`, `src/http/send.ts`):
  - SigV4 signs the final request after variables resolve. The body is materialized first (multipart and form included) so the payload hash matches the bytes sent.
  - Digest: one unauthenticated send, then one retry when a usable challenge arrives (strongest of SHA-256 / MD5, `qop=auth` or none).
  - Client certs: an undici Agent with cert/key/pfx/passphrase. The extra CA is added to `tls.rootCertificates`, so verification stays on. The certificate files are read through the upload FileReader (workspace rule, confirmation outside it). The confirmation dialog names client certificates and explains they are presented, not uploaded.
  - Secrets (secret key, session token, digest password, passphrase) go to the redactor before anything is sent. Unresolved variables block the send.
  - WebSocket/SSE/gRPC/Socket.IO refuse these with a clear message, so nothing connects silently without them.
- Webview: Digest and AWS SigV4 in the Auth tab. A Client certificate section in Settings (PEM/PFX switch, Choose file buttons, passphrase field, invalid-combination note).
- CLI (`cli/internal/runner/sign.go`): same behavior in `plainwire run`. Cert files follow `--root` / `--allow-files-outside-root`.
- Import/export: Postman `awsv4` and `digest` import (secrets moved to `.env`). cURL export emits `--aws-sigv4`, `--digest`, `--cert`/`--key`/`--pass`/`--cert-type P12`/`--cacert`. Snippets note what they do not include.

## Evidence

- `tsc --noEmit`, `npm run lint`: clean. `npm run smoke`: SMOKE OK.
- `npx vitest run`: 36 files, 624 tests passed (was 609). New `test/auth-sign.test.ts` (15 tests):
  - SigV4: the AWS test-suite vector `get-vanilla` gives the exact signature `5fa00fa3...fbf31`. In an end-to-end run against a local server with a multipart body and s3, the server-side sha256 of the received body equals `X-Amz-Content-Sha256`, the session token arrives, and the secret is masked in the result and in the echoed body. Unresolved or empty fields mean nothing is sent.
  - Digest: matches the RFC 7616 MD5 (`8ca523f5...`) and SHA-256 (`753927fa...`) examples. The challenge parser handles multiple and quoted challenges. The strongest challenge is picked; auth-int-only and SHA-512-256 are skipped. End to end, a local server verifies the response with its own code: 2 calls, 200, password never in the output. A Basic-only 401 gets no retry.
  - mTLS: certificates are generated with openssl per run (CA, server with an IP SAN, client, PFX, AES-256 encrypted PKCS#8 key) against an https server with `requestCert` + `rejectUnauthorized`:
    - PEM, PFX with `{{var}}` passphrase, and encrypted key all succeed with verification ON.
    - A wrong passphrase fails, and no passphrase appears in the output.
    - No client cert: the server refuses. No extra CA: the "TLS/certificate check failed" message (verification stays on).
    - Outside-workspace CA: refused unless allowed. No reader: not sent. Half settings: not sent, with a reason.
  - Format round-trip, cURL export, snippet note, streaming refusal, Postman import + scrub.
- Four older tests expected Postman digest/awsv4 to be dropped with a warning. They now assert the new, supported mapping. Not weakened: each checks the imported auth object.
- Fixed a pre-existing lint error in `test/import-preview.test.ts` (unused destructured `_d`).
- Seen once: `test/authcode.test.ts > fixed redirect URI is honoured` failed in one full run (fixed port 8765 under parallel load). It passed 3/3 in isolation and in the next full run. Pre-existing flake, not related to this change.
- `cd cli && go vet ./... && go test -count=1 ./...`: 10 packages ok. New `internal/runner/sign_test.go`:
  - The same SigV4 vector.
  - End-to-end SigV4 with s3 payload hash, session token and masking. Missing region means not sent.
  - End-to-end Digest verified by the server, strongest-challenge pick, auth-int skip.
  - mTLS with Go-generated certificates (PEM, PFX via go-pkcs12, encrypted PKCS#8 via youmark/pkcs8), wrong passphrase, no cert, no CA, outside root, half settings.
- VSIX: 560.3 KB (573748 bytes), 35 files (was 551.91 KB). `aws4_request` is present in the bundled dist. Installed into an isolated profile (`/tmp/pw-iso11`); `--list-extensions` shows shuraim.plainwire@0.1.0, and the installed bundle contains the signer.
- CLI binary (linux/amd64, `-trimpath -s -w`): 8.03 MB, up from 7.34 MB for the previous dist binary (about +0.7 MB). Dist binaries in `cli/dist` were not rebuilt (release step).

## Dependency choices

| Where | Library | Version | License | Why |
| --- | --- | --- | --- | --- |
| Extension | aws4 | 1.13.2 | MIT | De-facto SigV4 signer, no dependencies, 42 KB unpacked, about 8 KB in the bundle |
| Extension | (none) Digest | - | - | Hashes from node:crypto. The npm digest clients wrap their own HTTP stacks (axios/node-fetch) and do not fit our fetch pipeline with redirects, the cookie jar and the host gate. About 80 lines, checked against the RFC 7616 vectors |
| Extension | (none) mTLS | - | - | Node TLS through an undici Agent (the same class as the global dispatcher) |
| CLI | github.com/aws/aws-sdk-go-v2 (aws/signer/v4) | 1.50.0 | Apache-2.0 | Official signer. Pulls github.com/aws/smithy-go 1.30.1 (Apache-2.0) |
| CLI | github.com/icholy/digest | 1.2.1 | MIT | Maintained Digest challenge parser and response builder |
| CLI | software.sslmate.com/src/go-pkcs12 | 0.8.0 | BSD-3-Clause | Maintained PKCS#12 decoder (the x/crypto one is deprecated) |
| CLI | github.com/youmark/pkcs8 | 2024-07-26 | MIT | Encrypted PKCS#8 private keys (not supported by the Go standard library) |
| CLI | golang.org/x/crypto | 0.61.0 | BSD-3-Clause | Indirect (pkcs8). Raised to latest from the 0.22 it asked for |

Before this item the CLI used only the Go standard library. The module's `go` line is now 1.26.0 (required by the newest x/crypto and go-pkcs12). The local toolchain is go1.27.4.

## Model split

Opus 5.5 coordinator solo. No subagents.

## Gaps

- No GUI check (no display). Not tested against real AWS (API Gateway / S3) or a third-party mTLS server; only local servers and published test vectors. Listed in TODO.
- Not supported on WebSocket/SSE/gRPC/Socket.IO (refused clearly). No Digest `auth-int`, `SHA-512-256` or `userhash`.
- SigV4 is not re-signed on same-origin redirects to another path.
- cURL import does not parse `--digest` / `--aws-sigv4` / `--cert`. Thunder Client AWS/NTLM import is not done. No NTLM auth.
- cURL export `--cacert` replaces curl's roots, while Plainwire adds to them (documented).
