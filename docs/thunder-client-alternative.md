---
title: "Thunder Client alternative for VS Code: Plainwire (free, no login, git-native)"
description: "Plainwire is a free, open-source Thunder Client alternative for VS Code. Requests are plain JSON files in your repo, no account, no telemetry, imports Thunder Client collections."
permalink: /thunder-client-alternative/
---

# A Thunder Client alternative for VS Code

Plainwire is an API client that runs inside VS Code, like Thunder Client. The difference: every request is one plain JSON file in your repository, there is no account or sign-in, and saving to your workspace is free and will never be paywalled.

![Plainwire request editor with a POST request and its JSON response](https://raw.githubusercontent.com/Shuraim66/plainwire/main/images/01-editor-response.png)

## Why people switch

- **Requests live in git.** One readable file per request under `plainwire/`; folders are collections. Review them in pull requests next to the code they test.
- **No account, no telemetry.** Plainwire makes no network calls except the requests you send.
- **Free core, MIT licensed.** Source on GitHub.
- **Import your Thunder Client collections** with one command (*Plainwire: Import from Thunder Client*); secrets found during import are moved to `.env`. See [Migrating from Thunder Client](MIGRATING_FROM_THUNDER.md).

## Honest comparison

| | Plainwire | Thunder Client |
| --- | --- | --- |
| Runs in VS Code | Yes | Yes |
| Account needed | No, never | Check [their site](https://www.thunderclient.com/) |
| Where requests live | Plain JSON files in your repo | Extension storage by default; git/workspace sync per their [pricing page](https://www.thunderclient.com/pricing) |
| Price | Free core, open source (MIT) | Free plan plus paid plans ([pricing](https://www.thunderclient.com/pricing)) |
| Protocols | HTTP, GraphQL, WebSocket, SSE, Socket.IO, gRPC | Check their docs |
| CLI for CI | `plainwire run` (table, JSON, JUnit, HTML) | Check their docs |

Competitor products change often; check the linked official pages. Full table with sources: [COMPARISON.md](COMPARISON.md).

## Where Plainwire is weaker

- New project, small user base so far.
- Scripts are a sandboxed subset (`pw.*`, a subset of Postman's `pm.*`), so some scripts need small rewrites.
- VS Code / Open VSX editors only, no standalone app.

## Install

- [Visual Studio Marketplace](https://marketplace.visualstudio.com/items?itemName=shuraim.plainwire) (VS Code)
- [Open VSX](https://open-vsx.org/extension/shuraim/plainwire) (VSCodium, Cursor and other Open VSX editors)
- [GitHub](https://github.com/Shuraim66/plainwire) (source, MIT license, releases, CLI)

Or in VS Code: Extensions view, search for **Plainwire**, Install.
