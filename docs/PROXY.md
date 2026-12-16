# Proxy

Plainwire can send requests through an HTTP, HTTPS or SOCKS5 proxy.

## Where to find it

Open any request and go to its **Settings** tab. The **Proxy** box says how that request connects (through which proxy and where the setting came from, or directly), with two buttons:

- **Proxy settings...** opens the `plainwire.proxy`, `plainwire.proxyBypass` and `plainwire.proxyFromEnvironment` settings (also: Command Palette > Plainwire: Proxy Settings..., or the ... menu of the Requests view).
- **Set proxy credentials...** stores the username and password in VS Code SecretStorage.

## Where the proxy comes from (extension)
1. `plainwire.proxy` (user settings only, so a shared workspace cannot redirect your traffic):
   `http://host:port`, `https://host:port`, `socks5://host:port` (DNS resolved on your machine) or
   `socks5h://host:port` (DNS resolved by the proxy). A bare `host:port` means `http://`.
2. If that is empty and `plainwire.proxyFromEnvironment` is on (the default): VS Code's `http.proxy`
   and `http.noProxy`, then `HTTPS_PROXY` (https targets), `HTTP_PROXY` (http targets), `ALL_PROXY`
   and `NO_PROXY` from the environment VS Code was started with.

`plainwire.proxyBypass` lists hosts that connect directly (NO_PROXY syntax: `example.com` also
covers its subdomains, `.corp`, `*.corp`, `10.0.0.5`, `host:8080`, `*`). Loopback hosts
(`localhost`, `127.x.x.x`, `::1`) never use a proxy.

## Credentials
Run **Plainwire: Set Proxy Credentials**. The username and password go to VS Code SecretStorage,
never to settings or request files. **Plainwire: Clear Proxy Credentials** removes them.
Credentials inside a proxy URL (`http://user:pass@host`) also work. Wherever they come from, the
password is masked in every message, log, MCP result and export, and is sent only to the proxy
(HTTP `Proxy-Authorization: Basic`, or SOCKS5 username/password).

## How it works
Every connection is a tunnel: HTTP CONNECT for HTTP and HTTPS proxies, or a SOCKS5 CONNECT. For
`https://` targets TLS runs end to end inside the tunnel, so certificate checks, client certificates
(mTLS) and the per-request "Verify TLS certificate" setting work exactly as without a proxy. The
host trust prompt is about the target host, not the proxy. If the proxy setting is malformed or
the proxy cannot be reached, the request fails and nothing is sent directly.

## What goes through the proxy
| Path | Proxy |
|---|---|
| Editor: HTTP, GraphQL queries and mutations, SSE, NTLM, OAuth2 token requests | yes |
| Collection runner and load tests | yes (each request opens its own tunnel: no keep-alive through a proxy, so load-test numbers include the proxy handshake) |
| MCP server (`dist/mcp.js`) | `--proxy URL`, `--proxy-bypass a,b` and `--no-proxy-env` flags; otherwise the env variables |
| Go CLI (`plainwire run`, `plainwire mcp`) | `HTTP_PROXY` / `HTTPS_PROXY` / `NO_PROXY` (Go's standard rules; checked by a test). No proxy flag. |
| WebSocket, Socket.IO, GraphQL subscriptions | **no** (connect directly) |
| gRPC | not by Plainwire; grpc-js reads `grpc_proxy` / `https_proxy` itself (not tested) |

Not supported: PAC files and the operating system's proxy settings (only VS Code's `http.proxy`
and the env variables), SOCKS4, and NTLM/Kerberos authentication to the proxy itself.
