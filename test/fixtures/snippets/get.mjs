const res = await fetch("https://api.example.test/items?limit=5", {
  method: "GET",
  headers: {
    "Accept": "application/json",
  },
});
console.log(res.status, await res.text());
