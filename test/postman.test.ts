import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { detectKind, importPath } from '../src/importers';
import { countRequests, ImportFolder } from '../src/importers/types';
import { ApiRequest } from '../src/model/schema';
import { importPostmanCollection } from '../src/importers/postman';

const FX = path.join(__dirname, 'fixtures', 'postman');
function find(f: ImportFolder, name: string): ApiRequest | undefined {
  return f.requests.find((r) => r.name === name) ?? f.folders.map((c) => find(c, name)).find(Boolean);
}

describe('Postman v2.1 import', () => {
  const res = importPath(path.join(FX, 'collection.json'));
  const col = res.collections[0];

  it('detects and builds tree', () => {
    expect(col.name).toBe('Petstore');
    expect(countRequests(col)).toBe(11);
    expect(col.folders.map((f) => f.name)).toEqual(['Pets', 'Public']);
  });

  it('url object with query (disabled kept) and path variables', () => {
    const r = find(col, 'List pets')!;
    expect(r.url).toBe('{{baseUrl}}/pets');
    expect(r.params).toEqual([{ name: 'limit', value: '10' }, { name: 'offset', value: '0', enabled: false }]);
    expect(find(col, 'Get pet')!.url).toBe('{{baseUrl}}/pets/7');
  });

  it('auth inheritance: collection bearer, folder noauth, request basic, apikey header', () => {
    expect(find(col, 'List pets')!.auth).toEqual({ type: 'bearer', token: '{{token}}' });
    expect(find(col, 'Status')!.auth).toEqual({ type: 'none' });
    expect(find(col, 'Basic login')!.auth).toEqual({ type: 'basic', username: 'ada', password: 'hunter2' });
    const k = find(col, 'API key header')!;
    expect(k.auth).toEqual({ type: 'none' });
    expect(k.headers).toContainEqual({ name: 'X-Api-Key', value: '{{apiKey}}' });
  });

  it('bodies', () => {
    expect(find(col, 'Create pet')!.body).toEqual({ type: 'json', content: '{\n  "name": "Rex"\n}' });
    expect(find(col, 'Contact form')!.body).toEqual({ type: 'form-urlencoded', form: [{ name: 'email', value: 'a@b.c' }, { name: 'skip', value: '1', enabled: false }] });
    expect(find(col, 'Upload')!.body).toEqual({ type: 'form-data', form: [{ name: 'title', value: 'x' }, { name: 'file', value: '/tmp/x.png', type: 'file' }] });
    expect(find(col, 'GraphQL')!.body).toEqual({ type: 'graphql', content: '{ pets { id } }', variables: '' });
  });

  it('status test script -> expect; warnings for unsupported', () => {
    expect(find(col, 'List pets')!.expect).toEqual({ status: 200 });
    const w = res.warnings.join('\n');
    expect(w).toMatch(/Upload": 1 file upload\(s\) imported with the original path \(\/tmp\/x\.png\)/);
    expect(w).not.toMatch(/Digest thing.*digest/);
    expect(find(col, 'Digest thing')!.auth).toEqual({ type: 'digest', username: '', password: '' });
    expect(w).toMatch(/Trace.*TRACE not supported/);
    expect(w).toMatch(/Collection-level scripts/);
    expect(find(col, 'Trace')!.method).toBe('GET');
  });

  it('collection variables become an environment (disabled skipped)', () => {
    expect(res.environments).toEqual([{ name: 'Petstore', vars: { baseUrl: 'https://petstore.example.com/v1' }, unreadable: [] }]);
  });

  it('environment file with secret type', () => {
    expect(detectKind(JSON.parse(fs.readFileSync(path.join(FX, 'environment.json'), 'utf8')))).toBe('postman-environment');
    const e = importPath(path.join(FX, 'environment.json')).environments[0];
    expect(e.name).toBe('Petstore Prod');
    expect(e.vars).toEqual({ baseUrl: 'https://petstore.example.com/v1', token: 'prod-token-xyz', region: 'us' });
    expect(e.secretKeys).toEqual(['token']);
  });

  it('rejects non-postman and v1', () => {
    expect(importPostmanCollection({ foo: 1 }).skipped.length).toBe(1);
    expect(importPostmanCollection({ info: { schema: 'https://schema.getpostman.com/json/collection/v1.0.0/collection.json' }, item: [] }).skipped[0]).toMatch(/v1/);
  });
});
