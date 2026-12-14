# Replace {{variables}} with real values (Plainwire does not resolve them into snippets, so secrets stay out).
import requests

with open("fixtures/avatar.png", "rb") as f0, open("docs/a \"b\".pdf", "rb") as f1:
    res = requests.request(
        "POST",
        "https://api.example.test/avatars",
        auth=("{{user}}", "{{PASSWORD}}"),
        files=[
            ("title", (None, "Profile {{who}}")),
            ("avatar", ("avatar.png", f0)),
            ("doc", ("report.pdf", f1, "application/pdf")),
        ],
        allow_redirects=False,
        timeout=2.5,
    )
    print(res.status_code, res.text)
