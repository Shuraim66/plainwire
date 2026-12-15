# Licensing (code only)

Post-launch 12. Plainwire's core is free forever. A future Pro tier unlocks extras with an **offline** license key. No feature is gated yet: this release adds only the license machinery.

## Promises

- **Never phones home.** The key is verified on your machine with Ed25519 (`node:crypto`). No activation server, no account, no telemetry, no device ID.
- **Stored only in VS Code secret storage** (`plainwire.licenseKey`), never in settings or workspace files, and never printed.
- **Missing, invalid or expired key = free.** Nothing free ever stops working, and an expired Pro license simply falls back to the free plan.

## Commands

- **Plainwire: Enter License Key...** (password input; an invalid key is not saved)
- **Plainwire: License Status**
- **Plainwire: Remove License Key**

The context key `plainwire.pro` is true only while a valid key is present. Future Pro menu items can use it in their `when` clauses, and they must still behave sensibly without it.

## Key format

```
PW1.<base64url(JSON payload)>.<base64url(Ed25519 signature over "PW1.<payload part>")>
```

Payload: `{ "v": 1, "id": "<Paddle transaction id>", "plan": "pro", "name"?: "<licensee>", "iat": <unix>, "exp"?: <unix> }`. No `exp` means perpetual. Expiry is checked against the local clock. Whitespace (from copying out of an email) is ignored.

## Trusted public keys

`LICENSE_PUBLIC_KEYS` in `src/licensing/license.ts` is **empty**: no production key pair has been generated. Until the owner adds one, every key verifies as invalid ("this build has no license public key") and Plainwire runs as free.

To set it up (owner only, offline, never committed):
1. Generate an Ed25519 key pair on a trusted machine, e.g. `openssl genpkey -algorithm ed25519 -out license-private.pem`.
2. Put the raw 32-byte public key, base64, in `LICENSE_PUBLIC_KEYS`. Keep the private key out of the repo; a list allows key rotation.

## Paddle fulfillment (issuer side)

`src/licensing/issuer.ts` is for a small server the owner runs. Nothing in the extension imports it and it is not in the VSIX bundle. It:
- verifies a Paddle Billing webhook `Paddle-Signature` header (`ts=…;h1=…`, HMAC-SHA256 of `<ts>:<raw body>`, 5 s tolerance, several `h1` values allowed for secret rotation), per Paddle's public webhook docs;
- turns a `transaction.completed` event that buys a configured Pro price into a signed key (`licenseFromPaddleEvent`, price id -> license days or perpetual);
- leaves delivery (email) and storage to the caller.

No Paddle account was created, no Paddle API is called and no production keys were generated.

## Not yet

- No Pro features are gated (by design for now).
- No hosting for the webhook server, no email delivery, no refund/revocation list (offline keys can only expire; use term licenses to bound refunds).
- The Go CLI has no license check (it has no Pro features).
