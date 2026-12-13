# Changelog

## 0.1.0 - unreleased

First build.

- Requests stored as plain JSON files under `api/` (format version 1), folders as collections.
- Tree view with create, rename, delete, and automatic refresh on file changes.
- Webview request editor: method, URL, query params, headers, body (JSON, text, XML, form URL-encoded, multipart form, GraphQL), auth (none, basic, bearer), Send.
- Response view: status, time, size, headers, pretty-printed and highlighted JSON. In-memory history only.
- Environments in `api/environments.json`, `{{var}}` substitution, `.env` and `.env.<environment>` support, active environment picker.
- Thunder Client importer: exports, legacy, v3 split-file and v4 folder-tree local storage layouts.
- Postman importer: collection v2.0/v2.1 and environment files.
- Secrets found during import are moved to `.env` files and replaced with `{{VARIABLES}}`.
- Sequential collection runner with pass/fail on status code.
- No account, no telemetry, offline.
