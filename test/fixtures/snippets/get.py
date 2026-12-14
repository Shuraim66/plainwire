import requests

res = requests.request(
    "GET",
    "https://api.example.test/items?limit=5",
    headers={
        "Accept": "application/json",
    },
)
print(res.status_code, res.text)
