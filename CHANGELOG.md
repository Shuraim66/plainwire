# Changelog

## 0.1.0 - unreleased

First build.

- Security: first send to a new host asks first (QA finding 5). Send, Run Collection and running all requests resolve the final URL, and a modal dialog asks before sending to an origin not yet trusted in this workspace (Allow once, Always allow, Cancel). Only variable names are shown, never values. Trusted hosts live in workspace storage, not in the repo. Localhost, 127.0.0.1 and [::1] are trusted by default. New command **Plainwire: Manage Trusted Hosts** and setting `plainwire.confirmNewHosts` (default on, user-level only).

- Renamed from "Local API Client" to Plainwire before first release (extension ID, command IDs, settings and views now use `plainwire`).

- Requests stored as plain JSON files under `api/` (format version 1), folders as collections.
- Tree view with create, rename, delete, and automatic refresh on file changes.
- Webview request editor: method, URL, query params, headers, body (JSON, text, XML, form URL-encoded, multipart form, GraphQL), auth (none, basic, bearer), Send.
- Response view: status, time, size, headers, pretty-printed and highlighted JSON. In-memory history only.
- Environments in `api/environments.json`, `{{var}}` substitution, `.env` and `.env.<environment>` support, active environment picker.
- Thunder Client importer: exports, legacy, v3 split-file and v4 folder-tree local storage layouts.
- Postman importer: collection v2.0/v2.1 and environment files.
- Secrets found during import are moved to `.env` files and replaced with `{{VARIABLES}}`.
- Sequential collection runner with pass/fail on status code.
- cURL import (parse only, secrets moved to `.env`) and Copy as cURL.
- Security: writes confined to the api folder (symlinks, `..`, absolute paths, reserved Windows names); manual redirects that drop secret headers across origins and refuse https to http; http/https only; 50 MB decoded response cap; `__proto__`/`constructor` keys ignored in environments.
- Importer fixes: empty Thunder path params become `{{var}}` placeholders, Thunder folder `containerId` cycles no longer drop requests, empty Postman collection scripts are not counted.
- No account, no telemetry, offline.
