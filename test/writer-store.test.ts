import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { importPath } from '../src/importers';
import { writeImport } from '../src/importers/writer';
import { parseEnvironments } from '../src/model/environments';
import { parseRequest } from '../src/model/schema';
import { createFolder, createRequestFile, flattenRequests, readRequest, renameFolder, renameRequestFile, scanFolder } from '../src/model/store';
import { parseDotenv } from '../src/model/variables';

const FX = path.join(__dirname, 'fixtures');
let root: string;
let api: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'lac-ws-'));
  api = path.join(root, 'api');
});

function allFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (d: string) => fs.readdirSync(d, { withFileTypes: true }).forEach((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : out.push(path.relative(dir, path.join(d, e.name)))));
  walk(dir);
  return out.sort();
}

describe('import writer', () => {
  it('writes readable files, moves secrets to .env, never overwrites', () => {
    const rep = writeImport(importPath(path.join(FX, 'thunder', 'export-collection.json')), root, api);
    expect(rep.requests).toBe(8);
    const files = allFiles(api);
    expect(files).toContain('demo-api/users/create-user.json');
    expect(files).toContain('demo-api/users/admin/delete-user.json');
    const create = parseRequest(fs.readFileSync(path.join(api, 'demo-api/users/create-user.json'), 'utf8'));
    expect(create.auth).toEqual({ type: 'bearer', token: '{{CREATE_USER_TOKEN}}' });
    const login = parseRequest(fs.readFileSync(path.join(api, 'demo-api/login-form.json'), 'utf8'));
    expect(login.headers).toContainEqual({ name: 'x-api-key', value: '{{LOGIN_FORM_X_API_KEY}}' });
    const dot = parseDotenv(fs.readFileSync(path.join(root, '.env'), 'utf8'));
    expect(dot).toEqual({ CREATE_USER_TOKEN: 'sk_live_abc123', LOGIN_FORM_X_API_KEY: 'literal-key-999' });
    // no secret literal anywhere under api/
    for (const f of files) {
      const t = fs.readFileSync(path.join(api, f), 'utf8');
      expect(t).not.toContain('sk_live_abc123');
      expect(t).not.toContain('literal-key-999');
    }
    // second import goes to a new folder, nothing overwritten, .env keys not duplicated
    const rep2 = writeImport(importPath(path.join(FX, 'thunder', 'export-collection.json')), root, api);
    expect(rep2.collections[0].dir).toBe(path.join(api, 'demo-api-2'));
    expect(Object.keys(parseDotenv(fs.readFileSync(path.join(root, '.env'), 'utf8')))).toHaveLength(2);
  });

  it('environments merge into environments.json, secrets into .env.<name>', () => {
    fs.mkdirSync(api, { recursive: true });
    fs.writeFileSync(path.join(api, 'environments.json'), JSON.stringify({ kind: 'environments', version: 1, environments: { staging: { keep: 'me' } } }));
    fs.writeFileSync(path.join(root, '.env'), 'EXISTING=1\n');
    const rep = writeImport(importPath(path.join(FX, 'thunder', 'export-env.json')), root, api);
    const envs = parseEnvironments(fs.readFileSync(path.join(api, 'environments.json'), 'utf8'));
    expect(envs.environments.staging).toEqual({ keep: 'me' });
    expect(envs.environments['Staging-2']).toEqual({ baseUrl: 'https://staging.example.com', region: 'eu' });
    expect(rep.environments).toEqual(['Staging-2']);
    expect(parseDotenv(fs.readFileSync(path.join(root, '.env.staging-2'), 'utf8'))).toEqual({ apiToken: 'tok_staging_123' });
    // Regression (env "Opensearch" -> .env.opensearch): casing differs, no manual rename is asked for.
    expect(rep.warnings.some((w) => /rename the environment/.test(w))).toBe(false);
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toBe('EXISTING=1\n');
  });

  it('postman secret-typed env var goes to .env, encrypted thunder vars reported', () => {
    writeImport(importPath(path.join(FX, 'postman', 'environment.json')), root, api);
    expect(parseDotenv(fs.readFileSync(path.join(root, '.env.petstore-prod'), 'utf8'))).toEqual({ token: 'prod-token-xyz' });
    const rep = writeImport(importPath(path.join(FX, 'thunder', 'v3')), root, api);
    expect(rep.warnings.join('\n')).toMatch(/1 encrypted variable.*stripeKey/);
  });

  it('written tree is readable by the store', () => {
    writeImport(importPath(path.join(FX, 'postman', 'collection.json')), root, api);
    const tree = scanFolder(api);
    expect(tree.folders.map((f) => f.name)).toEqual(['petstore']);
    const reqs = flattenRequests(tree);
    expect(reqs).toHaveLength(11);
    expect(reqs.every((r) => !r.error)).toBe(true);
    // root-level order follows import order via seq
    expect(tree.folders[0].requests.map((r) => r.name)).toEqual(['Basic login', 'API key header', 'GraphQL', 'Digest thing', 'Trace']);
  });
});

describe('store', () => {
  it('create, rename, scan, ignores foreign JSON, flags invalid', () => {
    const users = createFolder(api, 'Users');
    const f = createRequestFile(users, 'Get user');
    const f2 = createRequestFile(users, 'Get user');
    expect(path.basename(f2)).toBe('get-user-2.json');
    fs.writeFileSync(path.join(api, 'package.json'), '{"name":"not ours"}');
    fs.writeFileSync(path.join(api, 'broken.json'), '{"kind":"request",');
    fs.writeFileSync(path.join(api, 'environments.json'), '{"kind":"environments","environments":{}}');
    const tree = scanFolder(api);
    expect(tree.requests.map((r) => [r.name, !!r.error])).toEqual([['broken', true]]);
    expect(tree.folders[0].requests).toHaveLength(2);
    const renamed = renameRequestFile(f, 'Fetch user');
    expect(path.basename(renamed)).toBe('fetch-user.json');
    expect(fs.existsSync(f)).toBe(false);
    expect(readRequest(renamed).name).toBe('Fetch user');
    const moved = renameFolder(users, 'People');
    expect(path.basename(moved)).toBe('people');
  });
});
