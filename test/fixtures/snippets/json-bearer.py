# Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
import requests

res = requests.request(
    "POST",
    "{{baseUrl}}/users?notify=true",
    headers={
        "X-Request-Id": "{{reqId}}",
        "Content-Type": "application/json",
        "Authorization": "Bearer {{API_TOKEN}}",
    },
    data="{\n  \"name\": \"{{name}}\",\n  \"note\": \"quote \\\" and \\\\ and é and `tick`\"\n}".encode("utf-8"),
)
print(res.status_code, res.text)
