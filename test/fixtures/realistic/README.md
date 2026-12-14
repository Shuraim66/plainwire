# Realistic fixtures (SYNTHETIC)

Everything in this folder is **synthetic test data**, hand-written for importer QA.
None of it is a real user export, and no real Thunder Client or Postman install produced it.

- `thunder-v4/` mimics a Thunder Client v4 data folder (`collections/<name>/_info.json`,
  nested folder directories with `_info.json`, one JSON file per request,
  `environments/tc_env_*.json`), shaped after `docs/THUNDER_FORMAT.md`. Field names that the
  doc does not pin down (e.g. the `preReq` script object) are best guesses.
- `postman/` is a Postman Collection v2.1 file and a Postman environment file.

Covered on purpose: nested folders, auth inherit chains, encrypted environment values,
pre-request/test scripts, form-urlencoded and form-data (with file fields), GraphQL,
XML, path params, disabled params/headers, unsupported auth/body/method types, and
literal secrets that the writer must move to `.env`. All hosts use `example.test`;
all "secrets" are fake.
