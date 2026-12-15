# Post-launch 12 - Licensing code only: PASS

## What shipped
- src/licensing/license.ts: offline Ed25519 verification of `PW1.<payload>.<sig>` keys (node:crypto, raw 32-byte public keys via the RFC 8410 SPKI prefix). States: none / invalid / expired / valid. Only valid means Pro; never throws; no network imports.
- Extension: Enter License Key (password input; invalid keys are not saved), License Status, Remove License Key. The key is kept in SecretStorage only, and the `plainwire.pro` context key is set. Loading fails safe to free if secret storage is unavailable (found by smoke: the harness has no `secrets`; activation no longer depends on it).
- src/licensing/issuer.ts (not bundled; checked in the built dist and the installed VSIX):
  - issueLicense;
  - Paddle Billing `Paddle-Signature` verification (ts;h1 HMAC-SHA256, 5 s tolerance, multiple h1);
  - licenseFromPaddleEvent (transaction.completed + configured price ids -> term or perpetual key).
- Nothing is gated. The free core is unchanged.

## Constraints honored
- No Paddle account and no Paddle API calls. No production keys: `LICENSE_PUBLIC_KEYS` is empty, so every key is free in this build (tested). Tests use ephemeral key pairs only.
- Never phones home, no telemetry, no account. An expired key falls back to free (tested, including the exact-second boundary).

## Evidence
- test/licensing.test.ts, 7 tests:
  - RFC 8032 test vector 1 through publicKeyFromRaw;
  - valid, perpetual and expired keys, plus the expiry boundary;
  - 9 tamper/junk cases, all free; email whitespace tolerated; a bad trusted-key entry is skipped;
  - an empty production key list means free;
  - no network APIs in license.ts, and the issuer is not imported or bundled;
  - Paddle signature with tolerance, tampering, a wrong secret and rotation;
  - fulfillment only for configured prices, with the term/perpetual expiry.
- Full suite: 41 files, 658 tests passed. tsc and eslint are clean. Smoke is OK (29/29 commands). Go: vet and tests all ok.
- VSIX: 35 files, 664.7 KB (680652 bytes, +1.6 KB). Isolated install at /tmp/pw-iso16: shuraim.plainwire@0.1.0; the installed package.json has enterLicense, and `Paddle-Signature` appears 0 times in the installed bundle.

## Dependencies
- None new (node:crypto only).

## Model split
- Opus 5.5 solo, no subagents.

## Gaps (need Shuraim)
- Production key pair and public key, Paddle account/prices/webhook secret, issuer hosting and email delivery, and which features Pro gates. No revocation (offline keys only expire).
- GUI not clicked through by a human (TODO entry).
