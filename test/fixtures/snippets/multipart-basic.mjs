import { openAsBlob } from "node:fs"; // Node 20+: file fields are read at run time
// Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
const form = new FormData();
form.append("title", "Profile {{who}}");
form.append("avatar", await openAsBlob("fixtures/avatar.png"), "avatar.png");
form.append("doc", await openAsBlob("docs/a \"b\".pdf", { type: "application/pdf" }), "report.pdf");
const res = await fetch("https://api.example.test/avatars", {
  method: "POST",
  headers: {
    "Authorization": "Basic " + btoa("{{user}}:{{PASSWORD}}"),
  },
  body: form,
  redirect: "manual",
  signal: AbortSignal.timeout(2500),
});
console.log(res.status, await res.text());
