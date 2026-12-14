// Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
const res = await fetch("{{baseUrl}}/users?notify=true", {
  method: "POST",
  headers: {
    "X-Request-Id": "{{reqId}}",
    "Content-Type": "application/json",
    "Authorization": "Bearer {{API_TOKEN}}",
  },
  body: "{\n  \"name\": \"{{name}}\",\n  \"note\": \"quote \\\" and \\\\ and é and `tick`\"\n}",
});
console.log(res.status, await res.text());
