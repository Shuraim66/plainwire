// Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
const res = await fetch("http://localhost:8080/login", {
  method: "POST",
  headers: {
    "Content-Type": "application/x-www-form-urlencoded",
  },
  body: new URLSearchParams([
    ["user", "ada"],
    ["pass", "{{PASSWORD}}"],
    ["q", "a b&c"],
  ]),
});
console.log(res.status, await res.text());
