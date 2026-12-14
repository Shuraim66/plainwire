# <OAUTH2_ACCESS_TOKEN>: get a client_credentials token from https://auth.test/token first.
# WARNING: TLS certificate verification is OFF for this request (settings.verifySsl = false).
import urllib3
urllib3.disable_warnings()  # verify=False below
import requests
# Plainwire follows at most 3 redirect(s) for this request; use a requests.Session with max_redirects to match.

with open("data/blob.bin", "rb") as f0:
    res = requests.request(
        "PUT",
        "https://self-signed.test/blob",
        headers={
            "Content-Type": "application/octet-stream",
            "Authorization": "Bearer <OAUTH2_ACCESS_TOKEN>",
        },
        data=f0,
        verify=False,
    )
    print(res.status_code, res.text)
