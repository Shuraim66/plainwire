import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importPath } from '../src/importers';
import { detectThunderLayout, importThunderDir, thunderCandidateDirs } from '../src/importers/thunder';
import { countRequests, ImportFolder } from '../src/importers/types';
import { ApiRequest } from '../src/model/schema';

const FX = path.join(__dirname, 'fixtures', 'thunder');

function find(f: ImportFolder, name: string): ApiRequest | undefined {
  return f.requests.find((r) => r.name === name) ?? f.folders.map((c) => find(c, name)).find(Boolean);
}

function snapshotDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const n of fs.readdirSync(d)) {
      const p = path.join(d, n);
      if (fs.statSync(p).isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8') + String(fs.statSync(p).mtimeMs);
    }
  };
  walk(dir);
  return out;
}

describe('Thunder Client export import', () => {
  const res = importPath(path.join(FX, 'export-collection.json'));
  const col = res.collections[0];

  it('builds the folder tree and counts', () => {
    expect(res.collections).toHaveLength(1);
    expect(col.name).toBe('Demo API');
    expect(countRequests(col)).toBe(8);
    expect(col.folders.map((f) => f.name)).toEqual(['Users']);
    expect(col.folders[0].folders.map((f) => f.name)).toEqual(['Admin']);
    expect(col.requests.map((r) => r.name)).toEqual(['Health', 'GraphQL search', 'Login form']);
    // sorted by sortNum within folder, then renumbered
    expect(col.folders[0].requests.map((r) => [r.name, r.seq])).toEqual([['Get user', 10], ['List users', 20], ['Create user', 30]]);
  });

  it('splits query from url when params mirror it, keeps disabled params', () => {
    const r = find(col, 'List users')!;
    expect(r.url).toBe('{{baseUrl}}/users');
    expect(r.params).toEqual([{ name: 'page', value: '2' }, { name: 'limit', value: '10' }, { name: 'sort', value: 'name', enabled: false }]);
    expect(r.headers).toContainEqual({ name: 'X-Debug', value: '1', enabled: false });
  });

  it('substitutes path params', () => {
    expect(find(col, 'Get user')!.url).toBe('{{baseUrl}}/users/42');
  });

  it('inherits auth from folder, then collection; merges collection headers', () => {
    expect(find(col, 'List users')!.auth).toEqual({ type: 'bearer', token: '{{TOKEN}}' });
    expect(find(col, 'Delete user')!.auth).toEqual({ type: 'basic', username: 'admin', password: '{{ADMIN_PASS}}' });
    expect(find(col, 'Health')!.headers).toContainEqual({ name: 'X-Client', value: 'demo' });
  });

  it('converts bodies: json lines, graphql, formencode', () => {
    expect(find(col, 'Create user')!.body).toEqual({ type: 'json', content: '{\n  "name": "Ada"\n}' });
    expect(find(col, 'GraphQL search')!.body).toEqual({ type: 'graphql', content: 'query { users { id } }', variables: '{"n": 1}' });
    expect(find(col, 'Login form')!.body).toEqual({ type: 'form-urlencoded', form: [{ name: 'user', value: 'ada' }, { name: 'debug', value: '1', enabled: false }] });
  });

  it('maps status tests to expect, warns on unsupported features', () => {
    expect(find(col, 'Health')!.expect).toEqual({ status: 200 });
    expect(find(col, 'Delete user')!.expect).toEqual({ status: 204 });
    // res-body contains is now converted to a declarative assertion instead of being dropped.
    expect(find(col, 'List users')!.expect).toEqual({ assertions: [{ source: 'body', op: 'contains', value: 'id' }] });
    const w = res.warnings.join('\n');
    expect(w).not.toMatch(/List users/);
    expect(w).toMatch(/Upload avatar": 1 file upload\(s\) imported with the original path \(\/tmp\/a\.png\)/);
    expect(find(col, 'Upload avatar')!.body).toEqual({ type: 'form-data', form: [{ name: 'userId', value: '1' }, { name: 'file', value: '/tmp/a.png', type: 'file' }] });
    expect(w).toMatch(/Upload avatar.*oauth2/);
  });

  it('imports exported environment', () => {
    const e = importPath(path.join(FX, 'export-env.json'));
    expect(e.environments).toEqual([{ name: 'Staging', vars: { baseUrl: 'https://staging.example.com', apiToken: 'tok_staging_123', region: 'eu' }, unreadable: [] }]);
  });
});

describe('Thunder Client local data layouts', () => {
  it('detects layouts', () => {
    expect(detectThunderLayout(path.join(FX, 'legacy'))).toBe('legacy');
    expect(detectThunderLayout(path.join(FX, 'v3'))).toBe('v3');
    expect(detectThunderLayout(path.join(FX, 'v4'))).toBe('v4');
    expect(detectThunderLayout(os.tmpdir() + '/definitely-not-here-xyz')).toBe('none');
  });

  it('legacy: joins requests to collections via colId, keeps orphans', () => {
    const r = importThunderDir(path.join(FX, 'legacy'));
    expect(r.collections.map((c) => [c.name, countRequests(c)])).toEqual([['Legacy Shop', 2], ['Thunder Uncollected', 1]]);
    expect(r.collections[0].folders[0].name).toBe('Orders');
    expect(r.environments.map((e) => e.name)).toEqual(['Local']);
  });

  it('v3: inline requests, encrypted env values reported not imported', () => {
    const r = importThunderDir(path.join(FX, 'v3'));
    expect(r.collections[0].name).toBe('Payments');
    expect(countRequests(r.collections[0])).toBe(2);
    expect(r.environments[0]).toEqual({ name: 'dev', vars: { api: 'http://localhost:4000' }, unreadable: ['stripeKey'] });
  });

  it('v4: directory tree with _info.json, folder auth inheritance, docs lines', () => {
    const r = importThunderDir(path.join(FX, 'v4'));
    const c = r.collections[0];
    expect(c.name).toBe('Demo v4');
    expect(countRequests(c)).toBe(2);
    expect(c.requests[0].docs).toBe('Lists all users.\nPaginated.');
    expect(c.requests[0].headers).toContainEqual({ name: 'X-Team', value: 'core' });
    expect(c.folders[0].name).toBe('Admin');
    expect(c.folders[0].requests[0].auth).toEqual({ type: 'bearer', token: '{{ADMIN_TOKEN}}' });
  });

  it('never modifies source data', () => {
    const before = snapshotDir(FX);
    importThunderDir(path.join(FX, 'v4'));
    importThunderDir(path.join(FX, 'v3'));
    importThunderDir(path.join(FX, 'legacy'));
    importPath(path.join(FX, 'export-collection.json'));
    expect(snapshotDir(FX)).toEqual(before);
  });

  it('finds candidate dirs in globalStorage and workspace', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'lac-home-'));
    const gs = path.join(home, '.config', 'Code', 'User', 'globalStorage', 'rangav.vscode-thunder-client');
    fs.mkdirSync(path.join(gs, 'collections', 'x'), { recursive: true });
    fs.writeFileSync(path.join(gs, 'collections', 'x', '_info.json'), '{}');
    const ws = path.join(home, 'proj');
    fs.mkdirSync(path.join(ws, 'thunder-tests'), { recursive: true });
    fs.writeFileSync(path.join(ws, 'thunder-tests', 'thunderclient.json'), '[]');
    expect(thunderCandidateDirs(home, 'linux', undefined, [ws])).toEqual([gs, path.join(ws, 'thunder-tests')]);
  });
});
