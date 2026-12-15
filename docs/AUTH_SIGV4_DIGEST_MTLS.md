# AWS SigV4, Digest auth and client certificates (mTLS)

Post-launch 6. Additive to file format version 1. Older Plainwire versions reject the new auth types with "unknown auth type" and ignore `settings.clientCert`.

## AWS Signature Version 4

```json
"auth": {
  "type": "awsv4",
  "accessKeyId": "{{AWS_ACCESS_KEY_ID}}",
  "secretAccessKey": "{{AWS_SECRET_ACCESS_KEY}}",
  "sessionToken": "{{AWS_SESSION_TOKEN}}",
  "region": "us-east-1",
  "service": "execute-api"
}
```

- `sessionToken` is optional (temporary STS credentials). It is sent as `X-Amz-Security-Token`.
- The request is signed on send, after variables are resolved and after the host check. The signature covers the final method, URL, headers and body bytes. Form and multipart bodies are serialized first, so the payload hash matches what is sent.
- For `service: "s3"`, `X-Amz-Content-Sha256` is added (signed payload, no `UNSIGNED-PAYLOAD`).
- Plainwire never reads `~/.aws`, environment credential chains, SSO or instance metadata. Keys come only from the request, normally `{{vars}}` from `.env`.
- Any `Authorization`, `X-Amz-Date`, `X-Amz-Security-Token` or `X-Amz-Content-Sha256` header you set yourself is replaced by the signature.
- A same-origin redirect to a different path is followed with the original signature, which AWS will reject. Cross-origin redirects drop `Authorization` as always.
- Libraries: `aws4` 1.13.2 (MIT, 42 KB unpacked) in the extension, `github.com/aws/aws-sdk-go-v2/aws/signer/v4` (Apache-2.0) in the CLI. Both are checked against the AWS test-suite vector `get-vanilla`.

## Digest

```json
"auth": { "type": "digest", "username": "ada", "password": "{{DIGEST_PASSWORD}}" }
```

- The request is sent once without credentials. If the server answers 401 with a `WWW-Authenticate: Digest` challenge, Plainwire computes the response and repeats the request once.
- Supported: `SHA-256`, `SHA-256-sess`, `MD5`, `MD5-sess`. `qop=auth`, or no qop (RFC 2069). With several challenges, the strongest one is used (SHA-256 first). `auth-int` only, `SHA-512-256` and `userhash` are not supported; the 401 is shown as-is.
- The password is never sent, only the hash. The body of the request is sent twice (first try and retry).
- If you set an `Authorization` header yourself, no retry happens.
- Extension: RFC 7616 hashes with `node:crypto` (no maintained small library fits fetch; the code is about 80 lines and checked against the RFC 7616 MD5 and SHA-256 examples). CLI: `github.com/icholy/digest` 1.2.1 (MIT).

## Client certificates (mutual TLS)

```json
"settings": {
  "clientCert": { "cert": "certs/client.crt", "key": "certs/client.key", "passphrase": "{{CERT_PASSPHRASE}}", "ca": "certs/ca.crt" }
}
```

or

```json
"settings": { "clientCert": { "pfx": "certs/client.p12", "passphrase": "{{P12_PASSPHRASE}}" } }
```

- Use either `cert` + `key` (PEM) or `pfx` (PKCS#12), not both. `passphrase` decrypts an encrypted key or the PFX.
- `ca` is an optional extra CA certificate (PEM). It is **added** to the system roots for this request, so a private CA works while certificate verification stays on. (cURL `--cacert` replaces the roots instead.)
- Paths resolve like file uploads: relative to the workspace folder (CLI: `--root`). Files outside it need confirmation in the editor (the dialog says they are client certificates) or `--allow-files-outside-root` in the CLI.
- Files are read only when sending. Their contents are never stored, logged or shown. The passphrase is masked everywhere.
- The settings are checked when sending, not when loading, so a half-filled form still saves. A bad combination fails with a clear reason and nothing is sent.
- Works with TLS verification on (default) or off (still loudly warned).
- CLI libraries: `software.sslmate.com/src/go-pkcs12` 0.8.0 (BSD-3-Clause) for PFX, `github.com/youmark/pkcs8` (MIT) for encrypted PKCS#8 keys. The extension uses Node's TLS stack through an undici Agent, with no extra dependency.

## Where it works

| | Editor send | Run Collection | CLI | WebSocket / SSE / gRPC / Socket.IO |
| --- | --- | --- | --- | --- |
| SigV4 | yes | yes | yes | refused with a clear message (not connected) |
| Digest | yes | yes | yes | refused |
| Client cert | yes | yes | yes | refused |

## Import and export

- Postman `awsv4` and `digest` auth are imported. Literal secrets (secret key, session token, password) move to `.env` like other secrets.
- cURL export: `--aws-sigv4 'aws:amz:<region>:<service>' -u key:secret`, `--digest -u user:pass`, `--cert` / `--key` / `--pass` / `--cert-type P12` / `--cacert`.
- Code snippets (fetch, Python, Go) note that these are not included.
