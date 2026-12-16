/**
 * Importer behaviour on the synthetic "realistic" fixtures in test/fixtures/realistic/
 * (Thunder Client v4 data folder, Postman v2.1 collection + environment).
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildRequest } from '../src/http/build';
import { detectKind, importPath } from '../src/importers';
import { detectThunderLayout } from '../src/importers/thunder';
import { countFolders, countRequests, ImportFolder } from '../src/importers/types';
import { writeImport } from '../src/importers/writer';
import { parseEnvironments } from '../src/model/environments';
import { ApiRequest } from '../src/model/schema';
import { readRequest, scanFolder, flattenRequests } from '../src/model/store';
import { parseDotenv } from '../src/model/variables';

const FX = path.join(__dirname, 'fixtures', 'realistic');
const TC = path.join(FX, 'thunder-v4');
const PM = path.join(FX, 'postman', 'shop-api.postman_collection.json');
const PME = path.join(FX, 'postman', 'staging.postman_environment.json');

function find(f: ImportFolder, name: string): ApiRequest {
  const r = f.requests.find((x) => x.name === name) ?? f.folders.map((c) => find0(c, name)).find(Boolean);
  if (!r) throw new Error(`request ${name} not found`);
  return r;
}
function find0(f: ImportFolder, name: string): ApiRequest | undefined {
  return f.requests.find((x) => x.name === name) ?? f.folders.map((c) => find0(c, name)).find(Boolean);
}
function snapshotDir(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) =>
    fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(dir, p)] = fs.readFileSync(p, 'utf8');
    });
  walk(dir);
  return out;
}

describe('realistic Thunder Client v4 data folder', () => {
  const before = snapshotDir(TC);
  const res = importPath(TC);
  const [shop, internal] = res.collections;

  it('detects v4 and builds both collections with nested folders in sortNum order', () => {
    expect(detectThunderLayout(TC)).toBe('v4');
    expect(res.collections.map((c) => c.name)).toEqual(['Shop API', 'Internal tools']);
    expect(shop.folders.map((f) => f.name)).toEqual(['Auth', 'Orders']);
    expect(shop.folders[1].folders.map((f) => f.name)).toEqual(['Refunds']);
    expect(countRequests(shop)).toBe(9);
    expect(countFolders(shop)).toBe(3);
    expect(shop.requests.map((r) => r.name)).toEqual(['Get product', 'List products', 'GraphQL search']);
    expect(shop.requests.map((r) => r.seq)).toEqual([10, 20, 30]);
    expect(res.skipped).toEqual([]);
  });

  it('auth: inherit resolves through folder chain; folder "none" overrides collection bearer', () => {
    expect(find(shop, 'List products').auth).toEqual({ type: 'bearer', token: '{{accessToken}}' });
    expect(find(shop, 'Refund status').auth).toEqual({ type: 'bearer', token: '{{accessToken}}' }); // Refunds(inherit) -> Orders -> collection
    expect(find(shop, 'Login (form)').auth).toEqual({ type: 'none' });
    expect(find(shop, 'Me (basic auth)').auth).toEqual({ type: 'basic', username: 'qa-bot', password: 'hunter2-literal' });
    expect(find(shop, 'Issue refund').auth).toEqual({ type: 'none' });
  });

  it('headers: request first, then folder then collection; disabled stays disabled', () => {
    expect(find(shop, 'Create order').headers.map((h) => h.name)).toEqual(['Content-Type', 'Idempotency-Key', 'X-Tenant', 'Accept', 'X-Client']);
    expect(find(shop, 'Create order').headers.find((h) => h.name === 'X-Client')!.enabled).toBe(false);
    expect(find(shop, 'Login (form)').headers.map((h) => h.name)).not.toContain('X-Tenant');
  });

  it('url/params: query split out, disabled param kept, path params substituted (:x and {x})', () => {
    const l = find(shop, 'List products');
    expect(l.url).toBe('{{baseUrl}}/v2/products');
    expect(l.params).toEqual([{ name: 'limit', value: '25' }, { name: 'category', value: 'shoes' }, { name: 'debug', value: '1', enabled: false }]);
    expect(find(shop, 'Get product').url).toBe('{{baseUrl}}/v2/products/sku_8841');
    expect(find(shop, 'Upload invoice').url).toBe('{{baseUrl}}/v2/orders/ord_1001/invoice');
  });

  // Was a bug: an empty Thunder path
  // param leaves a literal ":orderId" in the URL, which is then sent verbatim. The Postman
  // importer turns the same case into "{{orderId}}" (postman.ts:91) so it is reported as a
  // missing variable instead. Fixed in importer (regression test).
  it('empty path param becomes a {{var}} placeholder like the Postman importer', () => {
    expect(find(shop, 'Issue refund').url).toBe('{{baseUrl}}/v2/orders/{{orderId}}/refunds');
  });

  it('bodies: json (unicode), form-urlencoded, form-data with file paths, graphql line arrays, xml', () => {
    expect(find(shop, 'Create order').body.content).toContain('Grüße 🚚');
    expect(find(shop, 'Login (form)').body.type).toBe('form-urlencoded');
    expect(find(shop, 'Login (form)').body.form).toContainEqual({ name: 'scope', value: 'read write', enabled: false });
    expect(find(shop, 'Upload invoice').body).toEqual({ type: 'form-data', form: [{ name: 'note', value: 'paid' }, { name: 'draft', value: 'true', enabled: false }, { name: 'file', value: '/home/someone/invoice.pdf', type: 'file' }] });
    const g = find(shop, 'GraphQL search').body;
    expect(g.type).toBe('graphql');
    expect(g.content).toBe('query Search($q: String!) {\n  products(query: $q) { id name price }\n}');
    expect(JSON.parse(g.variables!)).toEqual({ q: 'running shoes' });
    expect(find(shop, 'Issue refund').body).toEqual({ type: 'xml', content: '<refund><amount>10.00</amount></refund>' });
    expect(find(internal, 'Health').body).toEqual({ type: 'binary', file: '/tmp/x.bin' });
  });

  it('tests: status kept as expect, docs line arrays joined', () => {
    // Content-Type contains / response time are converted to declarative checks (docs/SCHEMA_PRELAUNCH.md).
    expect(find(shop, 'Create order').expect).toEqual({ status: 201, assertions: [{ source: 'header', name: 'content-type', op: 'contains', value: 'json' }] });
    expect(find(shop, 'List products').expect).toEqual({ status: 200, maxTimeMs: 799 });
    expect(find(shop, 'List products').docs).toBe('# List products\n\nPaginated with `limit` and `cursor`.');
  });

  it('warns about every lossy conversion', () => {
    const w = res.warnings.join('\n');
    expect(w).toContain('"Login (form)": scripts are not supported');
    expect(w).toContain('"List products": 1 test assertion(s) could not be converted; skipped: json-query json.items.length >');
    expect(w).toContain('"Login (form)": 1 test assertion(s) could not be converted; skipped: set-env-var json.access_token setto');
    expect(w).toContain('"Issue refund": auth type "oauth2" is not supported');
    expect(w).toContain('"Upload invoice": 1 file upload(s) imported with the original path (/home/someone/invoice.pdf)');
    expect(w).toContain('"Health": 1 file upload(s) imported with the original path (/tmp/x.bin)');
    expect(w).toContain('"WebDAV propfind": method PROPFIND not supported');
    expect(res.warnings).toHaveLength(7); // "Create order" Content-Type test is now converted, not dropped
  });

  it('environments: encrypted values are never imported, only reported by name', () => {
    expect(res.environments.map((e) => e.name)).toEqual(['local', 'staging']);
    const [local, staging] = res.environments;
    expect(local.unreadable).toEqual(['password']);
    expect(local.vars).not.toHaveProperty('password');
    expect(staging.unreadable).toEqual(['accessToken', 'clientSecret']);
    expect(JSON.stringify(res)).not.toContain('U2FsdGVkX1');
  });

  it('writes a clean workspace: no literal secrets in api/, encrypted names reported, source untouched', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-real-'));
    try {
      const api = path.join(ws, 'api');
      const rep = writeImport(importPath(TC), ws, api);
      expect(rep.requests).toBe(11);
      const all = Object.values(snapshotDir(api)).join('\n');
      for (const secret of ['hunter2-literal', 'sk_live_LITERAL_123', 'stg_plaintext_key_42', 'U2FsdGVkX1']) expect(all).not.toContain(secret);
      const dot = parseDotenv(fs.readFileSync(path.join(ws, '.env'), 'utf8'));
      expect(Object.values(dot)).toEqual(expect.arrayContaining(['hunter2-literal', 'sk_live_LITERAL_123']));
      expect(parseDotenv(fs.readFileSync(path.join(ws, '.env.staging'), 'utf8'))).toEqual({ apiKey: 'stg_plaintext_key_42' });
      expect(rep.warnings.join('\n')).toMatch(/Environment "staging": 2 encrypted variable\(s\).*accessToken, clientSecret/);
      const envs = parseEnvironments(fs.readFileSync(path.join(api, 'environments.json'), 'utf8'));
      expect(envs.environments.local).toEqual({ baseUrl: 'http://localhost:3000', tenant: 'acme', user: 'qa@example.test', accessToken: '' });
      // Every written file loads in the tree without error and builds.
      const flat = flattenRequests(scanFolder(api));
      expect(flat).toHaveLength(11);
      expect(flat.filter((n) => n.error)).toEqual([]);
      const b = buildRequest(readRequest(flat.find((n) => n.name === 'Create order')!.file), [envs.environments.local]);
      expect(b.url).toBe('http://localhost:3000/v2/orders');
      expect(b.missingVars).toEqual(['$guid']);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
    expect(snapshotDir(TC)).toEqual(before);
  });
});

describe('realistic Postman v2.1 collection + environment', () => {
  const raw = JSON.parse(fs.readFileSync(PM, 'utf8'));
  const res = importPath(PM);
  const col = res.collections[0];

  it('detects and builds a 3-level tree', () => {
    expect(detectKind(raw)).toBe('postman-collection');
    expect(col.name).toBe('Shop API (Postman)');
    expect(col.folders.map((f) => f.name)).toEqual(['Auth', 'Catalog', 'Orders']);
    expect(col.folders[1].folders.map((f) => f.name)).toEqual(['Products']);
    expect(countRequests(col)).toBe(9);
  });

  it('auth inheritance: collection bearer, folder noauth, request basic, apikey as header, digest folder auth inherited', () => {
    expect(find(col, 'List products').auth).toEqual({ type: 'bearer', token: '{{accessToken}}' });
    expect(find(col, 'GraphQL search').auth).toEqual({ type: 'bearer', token: '{{accessToken}}' });
    expect(find(col, 'Login').auth).toEqual({ type: 'none' });
    expect(find(col, 'Upload image').auth).toEqual({ type: 'basic', username: 'uploader', password: 'pa55-literal' });
    const k = find(col, 'API key whoami');
    expect(k.auth).toEqual({ type: 'none' });
    expect(k.headers).toEqual([{ name: 'X-Api-Key', value: 'pk_live_literal_77' }]);
    expect(find(col, 'Create order').auth).toEqual({ type: 'digest', username: 'x', password: '' });
  });

  it('url objects, path variables, disabled query/header kept disabled', () => {
    const l = find(col, 'List products');
    expect(l.url).toBe('{{baseUrl}}/{{apiVersion}}/products');
    expect(l.params).toEqual([{ name: 'limit', value: '25' }, { name: 'cursor', value: '', enabled: false }]);
    expect(l.headers[1]).toEqual({ name: 'X-Debug', value: '1', enabled: false });
    expect(l.docs).toBe('Lists products, newest first.');
    expect(find(col, 'Get product').url).toBe('{{baseUrl}}/{{apiVersion}}/products/sku_8841');
  });

  it('bodies and scripts', () => {
    expect(find(col, 'Login').body.form).toHaveLength(4);
    // Not a pure simple-assertion script: kept whole as a pw.* post script instead of a partial status check.
    expect(find(col, 'Login').expect).toBeUndefined();
    expect(find(col, 'Login').scripts?.post).toMatch(/pw\.(test|expect|response)/);
    expect(find(col, 'Login').scripts?.post).not.toMatch(/\bpm\./);
    expect(find(col, 'Upload image').body).toEqual({ type: 'form-data', form: [{ name: 'alt', value: 'Blue shoe' }, { name: 'image', value: '/Users/someone/shoe.png', type: 'file' }] });
    expect(find(col, 'GraphQL search').body).toEqual({ type: 'graphql', content: 'query Search($q: String!) {\n  products(query: $q) { id name }\n}', variables: '{"q":"shoes"}' });
    expect(find(col, 'Create order').body.type).toBe('json');
    expect(find(col, 'Create order').expect).toEqual({ status: 201 });
    expect(find(col, 'Upload binary').body).toEqual({ type: 'binary', file: '/tmp/a.bin' });
    expect(find(col, 'Purge (LINK)').method).toBe('GET');
  });

  it('warnings cover every lossy conversion; collection variables become an environment', () => {
    const w = res.warnings.join('\n');
    for (const s of ['"Login": post-request (test) script converted to pw.*', '"Upload image": 1 file upload(s) imported with the original path', '"Create order": 1 check(s) converted to expect; pre-request script converted to pw.*', '"Upload binary": 1 file upload(s) imported with the original path (/tmp/a.bin)', '"Purge (LINK)": method LINK', 'Collection variables were imported', 'Collection-level scripts']) {
      expect(w).toContain(s);
    }
    expect(res.environments).toEqual([{ name: 'Shop API (Postman)', vars: { baseUrl: 'https://api.shop.example.test', apiVersion: 'v2' }, unreadable: [] }]);
  });

  // Was a minor bug, now fixed: collection-level events are counted even when the
  // script body is empty (Postman exports an empty "test" event by default), so the warning
  // says "2" when only 1 script has content. Request-level counting already filters blanks.
  it('collection-level script warning ignores empty scripts', () => {
    expect(res.warnings).toContain('Collection-level scripts (1) are not supported; skipped.');
  });

  it('environment: disabled dropped, secret-typed keys flagged and moved to .env on write', () => {
    const e = importPath(PME);
    expect(e.environments[0].vars).not.toHaveProperty('legacyHost');
    expect(e.environments[0].secretKeys).toEqual(['password', 'accessToken', 'signingKey']);
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-pm-'));
    try {
      writeImport(e, ws, path.join(ws, 'api'));
      const envs = parseEnvironments(fs.readFileSync(path.join(ws, 'api', 'environments.json'), 'utf8'));
      expect(envs.environments['Shop staging']).toEqual({ baseUrl: 'https://staging.shop.example.test', user: 'qa@example.test', accessToken: '' });
      expect(parseDotenv(fs.readFileSync(path.join(ws, '.env.shop-staging'), 'utf8'))).toEqual({ password: 'stg-pass-literal', signingKey: 'abc' });
      const rep = writeImport(importPath(PM), ws, path.join(ws, 'api'));
      const all = Object.values(snapshotDir(path.join(ws, 'api'))).join('\n');
      expect(all).not.toContain('pk_live_literal_77');
      expect(all).not.toContain('pa55-literal');
      expect(rep.environments).toEqual(['Shop API (Postman)']);
    } finally {
      fs.rmSync(ws, { recursive: true, force: true });
    }
  });
});
