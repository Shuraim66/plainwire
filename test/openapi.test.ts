import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { describe, expect, it } from 'vitest';
import { importPathAsync } from '../src/importers';
import { importOpenApiText, varName } from '../src/importers/openapi';
import { ImportFolder } from '../src/importers/types';
import { formatReport, writeImport } from '../src/importers/writer';
import { ApiRequest, parseRequest, serializeRequest } from '../src/model/schema';
import { parseDotenv } from '../src/model/variables';

const FX = path.join(__dirname, 'fixtures', 'openapi');
function all(f: ImportFolder): ApiRequest[] {
  return [...f.requests, ...f.folders.flatMap(all)];
}
function find(f: ImportFolder, name: string): ApiRequest {
  const r = all(f).find((x) => x.name === name);
  if (!r) throw new Error(`no request ${name}`);
  return r;
}

describe('OpenAPI 3.0 YAML import', async () => {
  const res = await importPathAsync(path.join(FX, 'petstore-3.0.yaml'));
  const col = res.collections[0];

  it('groups operations by first tag, in tags order, untagged at the root', () => {
    expect(col.name).toBe('Petstore');
    expect(col.folders.map((f) => f.name)).toEqual(['store', 'pets']);
    expect(col.folders[1].requests.map((r) => r.name)).toEqual(['List pets', 'Create pet', 'Get pet', 'deletePet']);
    expect(col.requests.map((r) => r.name)).toEqual(['Login form']);
    expect(res.warnings).toContain('"Create pet" (POST /pets): tagged pets, store; placed in "pets" only.');
  });

  it('servers become environments with variable defaults and no trailing slash', () => {
    expect(res.environments.map((e) => [e.name, e.vars.baseUrl])).toEqual([
      ['Petstore - Production', 'https://eu.petstore.test/v1'],
      ['Petstore - Local', 'http://localhost:8080/v1'],
    ]);
  });

  it('parameters: examples/defaults, optional ones disabled, path-level merged, Accept ignored, $ref params', () => {
    const list = find(col, 'List pets');
    expect(list.url).toBe('{{baseUrl}}/pets');
    expect(list.params).toEqual([{ name: 'limit', value: '20' }, { name: 'tag', value: '', enabled: false }]);
    expect(list.headers).toEqual([{ name: 'X-Trace', value: '', enabled: false }]);
    expect(find(col, 'Get pet').url).toBe('{{baseUrl}}/pets/7');
    expect(find(col, 'deletePet').url).toBe('{{baseUrl}}/pets/{{petId}}');
  });

  it('JSON body from schema sample: readOnly skipped, circular ref terminated, other content types warned', () => {
    const b = find(col, 'Create pet').body;
    expect(b.type).toBe('json');
    const obj = JSON.parse(b.content!);
    expect(obj.name).toBe('Rex');
    expect(obj).not.toHaveProperty('id');
    expect(res.warnings.join('\n')).toMatch(/Create pet.*other content types not imported \(application\/xml\)/);
  });

  it('form bodies: urlencoded values and multipart file fields', () => {
    expect(find(col, 'Login form').body).toEqual({ type: 'form-urlencoded', form: [{ name: 'user', value: 'alice' }, { name: 'remember', value: 'true' }] });
    expect(find(col, 'Upload photo').body.form).toEqual([{ name: 'caption', value: 'Rex' }, { name: 'photo', value: '', type: 'file' }]);
  });

  it('security schemes become placeholders; operation security overrides, [] means none', () => {
    expect(find(col, 'List pets').auth).toEqual({ type: 'bearer', token: '{{BEARER_AUTH_TOKEN}}' });
    const get = find(col, 'Get pet');
    expect(get.auth.type).toBe('none');
    expect(get.headers).toEqual([{ name: 'X-API-Key', value: '{{API_KEY_HEADER}}' }, { name: 'Cookie', value: 'sid={{SESSION_COOKIE}}' }]);
    expect(find(col, 'deletePet').auth.type).toBe('none');
    expect(find(col, 'Upload photo').auth).toEqual({ type: 'basic', username: '{{BASIC_AUTH_USERNAME}}', password: '{{BASIC_AUTH_PASSWORD}}' });
    expect(find(col, 'Login form').auth).toMatchObject({ type: 'oauth2', grant: 'client_credentials', tokenUrl: 'https://auth.petstore.test/token', clientSecret: '{{OAUTH_CLIENT_SECRET}}', scope: 'read write' });
    expect(res.dotenvHints?.sort()).toEqual(['API_KEY_HEADER', 'BASIC_AUTH_PASSWORD', 'BASIC_AUTH_USERNAME', 'BEARER_AUTH_TOKEN', 'OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'SESSION_COOKIE']);
  });

  it('warns about skipped callbacks and links, docs keep operationId and deprecation', () => {
    const w = res.warnings.join('\n');
    expect(w).toMatch(/Create pet.*1 callback\(s\) skipped \(onAdopt\)/);
    expect(w).toMatch(/List pets.*1 response link\(s\) skipped/);
    expect(find(col, 'Get pet').docs).toContain('Deprecated');
    expect(find(col, 'List pets').docs).toBe('operationId: listPets');
  });

  it('every imported request round-trips through the request file format', () => {
    for (const r of [...all(col), ...all((importedComposed).collections[0])]) {
      expect(parseRequest(serializeRequest(r))).toEqual(parseRequest(serializeRequest(parseRequest(serializeRequest(r)))));
    }
  });
});

let importedComposed: Awaited<ReturnType<typeof importPathAsync>>;

describe('OpenAPI 3.1 JSON edge cases', async () => {
  importedComposed = await importPathAsync(path.join(FX, 'composed-3.1.json'));
  const res = importedComposed;
  const col = res.collections[0];
  const w = res.warnings.join('\n');

  it('warns about webhooks, TRACE, complex allOf/oneOf/discriminator, OIDC, external $ref, missing servers', () => {
    expect(w).toMatch(/1 webhook\(s\) skipped/);
    expect(w).toMatch(/TRACE \/shapes: method not supported/);
    expect(w).toMatch(/oneOf\/anyOf.*discriminator.*complex allOf/);
    expect(w).toMatch(/OpenID Connect for "oidc".*\{\{OIDC_ACCESS_TOKEN\}\}/);
    expect(w).toMatch(/1 external \$ref\(s\) were not resolved/);
    expect(w).toMatch(/No servers.*"Shapes - Local"/);
    expect(res.environments).toEqual([{ name: 'Shapes - Local', vars: { baseUrl: 'http://localhost' }, unreadable: [] }]);
  });

  it('named example wins over schema; vendor JSON keeps its Content-Type; octet-stream is a file body; cookie params', () => {
    expect(JSON.parse(find(col, 'Replace with example').body.content!)).toEqual({ kind: 'circle', r: 2 });
    expect(find(col, 'Create shape').headers).toEqual([{ name: 'Content-Type', value: 'application/vnd.shapes+json' }]);
    const raw = find(col, 'PUT /raw/{id}');
    expect(raw.url).toBe('{{baseUrl}}/raw/{{id}}');
    expect(raw.body).toEqual({ type: 'binary', file: '' });
    expect(raw.params).toEqual([{ name: 'q', value: 'a' }]);
    expect(raw.headers).toContainEqual({ name: 'Cookie', value: 'pref=dark' });
  });
});

describe('OpenAPI refusals and safety', () => {
  it('non-OpenAPI YAML is refused with a reason; an empty Swagger 2.0 document converts but has no operations', async () => {
    const sw = await importPathAsync(path.join(FX, 'swagger2.json'));
    expect(sw.warnings.join('\n')).toMatch(/Converted from Swagger 2.0/);
    expect(sw.skipped[0]).toMatch(/no operations/);
    expect((await importOpenApiText('a: 1\n', 'x.yaml')).skipped[0]).toMatch(/not an OpenAPI 3.0 \/ 3.1 or Swagger 2.0 document/);
    expect((await importOpenApiText('openapi: [unclosed', 'x.yaml')).skipped[0]).toMatch(/not valid JSON or YAML/);
  });

  it('YAML custom tags are not executed (safe schema)', async () => {
    const r = await importOpenApiText('openapi: 3.0.0\ninfo: {title: t}\npaths: !!js/function "function(){}"\n', 'x.yaml');
    expect(r.collections).toHaveLength(0);
    expect(r.skipped[0]).toMatch(/not valid JSON or YAML/);
  });

  it('never fetches external $refs over the network', async () => {
    let hits = 0;
    const srv = http.createServer((_q, s) => {
      hits++;
      s.end('{"type":"object","properties":{"leak":{"type":"string"}}}');
    });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = (srv.address() as { port: number }).port;
    const spec = { openapi: '3.0.0', info: { title: 't' }, paths: { '/a': { post: { requestBody: { content: { 'application/json': { schema: { $ref: `http://127.0.0.1:${port}/s.json` } } } }, responses: {} } } } };
    const r = await importOpenApiText(JSON.stringify(spec), 'x.json');
    srv.close();
    expect(hits).toBe(0);
    expect(r.warnings.join('\n')).toMatch(/external \$ref/);
  });

  it('never reads external $ref files', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-oa-'));
    fs.writeFileSync(path.join(dir, 'secret.json'), '{"type":"object","properties":{"SECRET_MARKER":{"type":"string"}}}');
    const spec = { openapi: '3.0.0', info: { title: 't' }, paths: { '/a': { post: { requestBody: { content: { 'application/json': { schema: { $ref: './secret.json' } } } }, responses: {} } } } };
    fs.writeFileSync(path.join(dir, 'api.json'), JSON.stringify(spec));
    const r = await importPathAsync(path.join(dir, 'api.json'));
    expect(JSON.stringify(r)).not.toContain('SECRET_MARKER');
  });

  it('variable names are UPPER_SNAKE', () => {
    expect(varName('petstore_auth', 'token')).toBe('PETSTORE_AUTH_TOKEN');
    expect(varName('apiKey')).toBe('API_KEY');
  });

  it('non-OpenAPI JSON still goes through the existing importers', async () => {
    const r = await importPathAsync(path.join(__dirname, 'fixtures', 'postman', 'collection.json'));
    expect(r.collections[0].name).toBe('Petstore');
    expect(r.warnings.join('\n')).not.toMatch(/OpenAPI/);
  });
});

describe('OpenAPI write: placeholders listed in .env as comments, never real values', async () => {
  const res = await importPathAsync(path.join(FX, 'petstore-3.0.yaml'));
  it('writes requests, environments and commented .env hints; second import adds no duplicates', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-oaw-'));
    fs.writeFileSync(path.join(root, '.env'), "BEARER_AUTH_TOKEN='already'\n");
    const apiDir = path.join(root, 'plainwire');
    const rep = writeImport(res, root, apiDir);
    expect(rep.requests).toBe(6);
    expect(rep.environments).toEqual(['Petstore - Production', 'Petstore - Local']);
    const dot = fs.readFileSync(path.join(root, '.env'), 'utf8');
    expect(dot).toContain('# OAUTH_CLIENT_SECRET=');
    expect(dot).not.toContain('# BEARER_AUTH_TOKEN=');
    // hints stay unresolved: only the pre-existing key is defined
    expect(Object.keys(parseDotenv(dot))).toEqual(['BEARER_AUTH_TOKEN']);
    expect(formatReport(rep)).toMatch(/Fill in before sending \(commented in \.env\): .*OAUTH_CLIENT_SECRET/);
    writeImport(res, root, apiDir);
    const again = fs.readFileSync(path.join(root, '.env'), 'utf8');
    expect(again.match(/# OAUTH_CLIENT_SECRET=/g)).toHaveLength(1);
    expect(fs.readdirSync(apiDir).sort()).toEqual(['environments.json', 'petstore', 'petstore-2']);
  });
});

describe('Swagger 2.0 import (swaggo-style, converted with swagger2openapi)', () => {
  for (const f of ['swaggo-2.0.yaml', 'swaggo-2.0.json']) {
    it(`${f}: imports like OpenAPI 3 with a conversion note`, async () => {
      const r = await importPathAsync(path.join(FX, f));
      expect(r.skipped).toEqual([]);
      expect(r.warnings[0]).toMatch(/Converted from Swagger 2.0 to OpenAPI 3\.0\.\d with swagger2openapi/);
      const all = r.collections[0].folders.flatMap((x) => x.requests).concat(r.collections[0].requests);
      const get = all.find((x) => x.name === 'Get user')!;
      expect(get.url).toBe('{{baseUrl}}/users/{{id}}');
      expect(get.auth).toEqual({ type: 'bearer', token: '{{BEARER_AUTH}}' });
      expect(get.headers.find((h) => /authorization/i.test(h.name))).toBeUndefined();
      const post = all.find((x) => x.name === 'Create user')!;
      expect(post.method).toBe('POST');
      expect(post.body.type).toBe('json');
      expect(JSON.parse(post.body.content ?? '')).toEqual({ name: 'Ada' });
      // host + basePath -> server URL
      expect(r.environments[0].vars.baseUrl).toBe('http://localhost:8080/api/v1');
      expect(r.dotenvHints).toContain('BEARER_AUTH');
    });
  }
  it('loadOpenApiSpec (mock server) also accepts Swagger 2.0', async () => {
    const { loadOpenApiSpec } = await import('../src/importers/openapi');
    const fs = await import('node:fs');
    const r = await loadOpenApiSpec(fs.readFileSync(path.join(FX, 'swaggo-2.0.yaml'), 'utf8'));
    expect(r.spec.openapi).toMatch(/^3\.0\./);
    expect(r.warnings[0]).toMatch(/Converted from Swagger 2.0/);
  });
});

describe('relative servers ask for the base URL at import', () => {
  it('Swagger 2.0 without host gives a relative /api/v1 server; applyBaseUrl joins the entered origin', async () => {
    const { relativeBaseUrls, applyBaseUrl, joinBaseUrl } = await import('../src/importers/types');
    const fs = await import('node:fs');
    const text = fs.readFileSync(path.join(FX, 'swaggo-2.0.yaml'), 'utf8').replace(/^host: .*\n/m, '');
    const r = await importOpenApiText(text, 'swagger.yaml');
    const rel = relativeBaseUrls([r]);
    expect(rel).toEqual([{ result: 0, env: 0, url: '/api/v1' }]);
    expect(r.warnings.join('\n')).toMatch(/not an absolute http\(s\) URL/);
    applyBaseUrl([r], rel[0], 'http://localhost:8080/');
    expect(r.environments[0].vars.baseUrl).toBe('http://localhost:8080/api/v1');
    expect(r.warnings.join('\n')).not.toMatch(/not an absolute http\(s\) URL/);
    expect(r.warnings.join('\n')).toMatch(/entered at import/);
    expect(relativeBaseUrls([r])).toEqual([]);
    expect(joinBaseUrl('https://a', 'v1/')).toBe('https://a/v1');
    expect(joinBaseUrl('https://a/', '')).toBe('https://a');
  });
});
