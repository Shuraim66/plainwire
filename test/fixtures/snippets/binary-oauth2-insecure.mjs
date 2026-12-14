import { readFile } from "node:fs/promises";
// <OAUTH2_ACCESS_TOKEN>: get a client_credentials token from https://auth.test/token first.
// WARNING: TLS certificate verification is OFF for this request (settings.verifySsl = false).
// fetch has no per-request switch for this; for a test server in Node, run with NODE_TLS_REJECT_UNAUTHORIZED=0 (never in production).
const res = await fetch("https://self-signed.test/blob", {
  method: "PUT",
  headers: {
    "Content-Type": "application/octet-stream",
    "Authorization": "Bearer <OAUTH2_ACCESS_TOKEN>",
  },
  body: await readFile("data/blob.bin"),
});
console.log(res.status, await res.text());
