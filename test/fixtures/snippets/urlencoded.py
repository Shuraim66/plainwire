# Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
import requests

res = requests.request(
    "POST",
    "http://localhost:8080/login",
    headers={
        "Content-Type": "application/x-www-form-urlencoded",
    },
    data=[
        ("user", "ada"),
        ("pass", "{{PASSWORD}}"),
        ("q", "a b&c"),
    ],
)
print(res.status_code, res.text)
