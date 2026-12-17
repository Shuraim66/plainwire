import { describe, it, expect } from 'vitest';
import { exportHttpFile, exportOpenApi, exportPostman, pmUrlParts, ExportFolder } from '../src/exporters/export';
import { parseRequest } from '../src/model/schema';
import { importPostmanCollection } from '../src/importers/postman';
import { importOpenApiText } from '../src/importers/openapi';

const mk = (o: Record<string, unknown>) => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'r', method: 'GET', url: '{{baseUrl}}/x', headers: [], body: { type: 'none' }, auth: { type: 'none' }, ...o }));

const tree: ExportFolder = {
  name: 'Shop',
  requests: [mk({ name: 'Health', url: 'https://shop.test/health' })],
  folders: [{
    name: 'Users', folders: [], requests: [
      mk({ name: 'Get user', url: '{{baseUrl}}/users/{{id}}', pathParams: [{ name: 'id', value: '42' }], params: [{ name: 'expand', value: 'org' }, { name: 'off', value: '1', enabled: false }], headers: [{ name: 'X-Trace', value: 't' }], auth: { type: 'bearer', token: '{{token}}' }, expect: { status: 200, assertions: [{ source: 'json', path: '$.id', op: 'exists' }] }, docs: 'Gets a user.' }),
      mk({ name: 'Create user', method: 'POST', url: '{{baseUrl}}/users', body: { type: 'json', content: '{"name":"a"}' }, auth: { type: 'basic', username: '{{u}}', password: '{{p}}' }, scripts: { post: "pw.test('ok', () => pw.response.to.have.status(201));" } }),
      mk({ name: 'Upload', method: 'POST', url: '{{baseUrl}}/files', body: { type: 'form-data', form: [{ name: 'f', value: 'a.png', type: 'file' }, { name: 'note', value: 'hi' }] } }),
      mk({ name: 'Query', method: 'POST', url: '{{baseUrl}}/graphql', body: { type: 'graphql', content: '{ me { id } }', variables: '{"a":1}' } }),
      mk({ name: 'Feed', protocol: 'websocket', url: 'wss://shop.test/ws' }),
    ],
  }],
};

describe('Postman export', () => {
  it('maps folders, url/query/path vars, auth, bodies, scripts and status test; round-trips through our importer', () => {
    const r = exportPostman(tree);
    expect(r.count).toBe(5);
    const j = JSON.parse(r.text);
    expect(j.info.schema).toContain('v2.1.0');
    const get = j.item[1].item[0];
    expect(get.request.url.raw).toBe('{{baseUrl}}/users/:id?expand=org');
    expect(get.request.url.variable).toEqual([{ key: 'id', value: '42' }]);
    expect(get.request.url.query[1]).toEqual({ key: 'off', value: '1', disabled: true });
    expect(get.request.auth).toEqual({ type: 'bearer', bearer: [{ key: 'token', value: '{{token}}', type: 'string' }] });
    expect(get.event[0].script.exec[0]).toContain('pm.response.to.have.status(200)');
    expect(j.item[1].item[1].event[0].script.exec.join('\n')).toContain("pm.test('ok'");
    expect(r.warnings.join('\n')).toMatch(/Feed.*websocket request not exported/);
    expect(r.warnings.join('\n')).toMatch(/Get user.*1 assertion/);
    const back = importPostmanCollection(j);
    const users = back.collections[0].folders[0].requests;
    expect(users[0].url).toBe('{{baseUrl}}/users/42');
    expect(users[1].body).toEqual({ type: 'json', content: '{"name":"a"}' });
    expect(users[2].body.form).toEqual([{ name: 'f', value: 'a.png', type: 'file' }, { name: 'note', value: 'hi' }]);
    expect(users[3].body.type).toBe('graphql');
  });
});

// Postman v2.1 schema rules for request.url (url object): host is string|string[],
// path string|(string|{type,value})[], query items {key: string|null, value: string|null, disabled?},
// variable items need key; protocol/port/hash strings.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function checkPmUrl(u: any) {
  expect(typeof u.raw).toBe('string');
  expect(Array.isArray(u.host) && u.host.every((x: unknown) => typeof x === 'string')).toBe(true);
  expect(Array.isArray(u.path) && u.path.every((x: unknown) => typeof x === 'string')).toBe(true);
  for (const k of ['protocol', 'port', 'hash']) if (k in u) expect(typeof u[k]).toBe('string');
  for (const q of u.query ?? []) { expect(q.key === null || typeof q.key === 'string').toBe(true); expect(q.value === null || typeof q.value === 'string').toBe(true); }
  for (const v of u.variable ?? []) expect(typeof v.key).toBe('string');
  // What Postman rebuilds from the parts must equal raw.
  const qs = (u.query ?? []).filter((q: { disabled?: boolean }) => !q.disabled).map((q: { key: string; value: string | null }) => (q.value === null ? q.key : `${q.key}=${q.value}`)).join('&');
  const rebuilt = `${u.protocol ? u.protocol + '://' : ''}${u.host.join('.')}${u.port ? ':' + u.port : ''}${u.path.length ? '/' + u.path.join('/') : ''}${qs ? '?' + qs : ''}${u.hash !== undefined ? '#' + u.hash : ''}`;
  expect(rebuilt).toBe(u.raw);
}

describe('Postman export: URL parts (Postman shows no URL from raw alone)', () => {
  it('Fleetlery-style {{baseUrl}}/branches requests get host/path/query/variable and round-trip', () => {
    const fleet: ExportFolder = { name: 'fleetlery-management-api', folders: [{ name: 'branches', folders: [], requests: [
      mk({ name: 'List branches', url: '{{baseUrl}}/branches', params: [{ name: 'cursor', value: '', enabled: false }, { name: 'limit', value: '', enabled: false }] }),
      mk({ name: 'Create branch', method: 'POST', url: '{{baseUrl}}/branches', body: { type: 'json', content: '{"name":"x"}' } }),
      mk({ name: 'Get branch', url: '{{baseUrl}}/branches/{{id}}', pathParams: [{ name: 'id', value: '' }] }),
      mk({ name: 'Token var in path', url: '{{baseUrl}}/branches/{{token}}' }),
    ] }], requests: [
      mk({ name: 'Login', method: 'POST', url: '{{baseUrl}}/auth/login' }),
      mk({ name: 'GraphQL', url: 'https://countries.trevorblades.com/' }),
      mk({ name: 'Port', url: 'http://localhost:3000/ready?x=1#frag' }),
      mk({ name: 'Var host+port', url: 'https://{{host}}:{{port}}/v1/a' }),
    ] };
    const j = JSON.parse(exportPostman(fleet).text);
    const [list, create, get, tok] = j.item[4].item.map((i: { request: { url: unknown } }) => i.request.url);
    expect(list).toEqual({ raw: '{{baseUrl}}/branches', host: ['{{baseUrl}}'], path: ['branches'], query: [{ key: 'cursor', value: '', disabled: true }, { key: 'limit', value: '', disabled: true }] });
    expect(create).toEqual({ raw: '{{baseUrl}}/branches', host: ['{{baseUrl}}'], path: ['branches'] });
    expect(get).toEqual({ raw: '{{baseUrl}}/branches/:id', host: ['{{baseUrl}}'], path: ['branches', ':id'], variable: [{ key: 'id', value: '' }] });
    expect(tok.path).toEqual(['branches', '{{token}}']);
    const [login, gql, port, vhp] = j.item.slice(0, 4).map((i: { request: { url: unknown } }) => i.request.url);
    expect(login).toMatchObject({ host: ['{{baseUrl}}'], path: ['auth', 'login'] });
    expect(gql).toMatchObject({ protocol: 'https', host: ['countries', 'trevorblades', 'com'], path: [''] });
    expect(port).toMatchObject({ protocol: 'http', host: ['localhost'], port: '3000', path: ['ready'], query: [{ key: 'x', value: '1' }], hash: 'frag' });
    expect(vhp).toMatchObject({ protocol: 'https', host: ['{{host}}'], port: '{{port}}', path: ['v1', 'a'] });
    for (const u of [list, create, get, tok, login, gql, port, vhp]) checkPmUrl(u);
    // Round trip through our importer, also when only host/path are present (as Postman re-exports).
    const back = importPostmanCollection(j).collections[0];
    expect(back.requests.map((r) => r.url)).toEqual(['{{baseUrl}}/auth/login', 'https://countries.trevorblades.com/', 'http://localhost:3000/ready#frag', 'https://{{host}}:{{port}}/v1/a']);
    expect(back.folders[0].requests.map((r) => r.url)).toEqual(['{{baseUrl}}/branches', '{{baseUrl}}/branches', '{{baseUrl}}/branches/{{id}}', '{{baseUrl}}/branches/{{token}}']);
    expect(back.folders[0].requests[0].params.map((p) => p.name)).toEqual(['cursor', 'limit']);
    const stripped = JSON.parse(JSON.stringify(j, (k, v) => (k === 'raw' && typeof v === 'string' && v.includes('branches') ? undefined : v)));
    expect(importPostmanCollection(stripped).collections[0].folders[0].requests[0].url).toBe('{{baseUrl}}/branches');
  });

  it('pmUrlParts edge cases', () => {
    expect(pmUrlParts('{{baseUrl}}')).toEqual({ host: ['{{baseUrl}}'], path: [], query: [] });
    expect(pmUrlParts('{{baseUrl}}/')).toEqual({ host: ['{{baseUrl}}'], path: [''], query: [] });
    expect(pmUrlParts('http://[::1]:8080/a?flag')).toEqual({ protocol: 'http', host: ['[::1]'], port: '8080', path: ['a'], query: [{ key: 'flag', value: null }] });
    expect(pmUrlParts('{{base}}/a/{{x/y}}/b').path).toEqual(['a', '{{x/y}}', 'b']);
  });
});

describe('OpenAPI export', () => {
  it('builds servers, paths with path params, parameters, bodies, security; imports back', async () => {
    const r = exportOpenApi(tree, { baseUrl: 'https://api.shop.test/v1' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = r.doc as Record<string, any>;
    expect(d.openapi).toBe('3.0.3');
    expect(d.servers).toEqual([{ url: 'https://shop.test' }, { url: 'https://api.shop.test/v1' }]);
    const op = d.paths['/users/{id}'].get;
    expect(op.operationId).toBe('getUser');
    expect(op.tags).toEqual(['Users']);
    expect(op.parameters).toContainEqual({ name: 'id', in: 'path', required: true, schema: { type: 'string' }, example: '42' });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect(op.parameters.find((p: any) => p.name === 'X-Trace').in).toBe('header');
    expect(op.security).toEqual([{ bearerAuth: [] }]);
    expect(d.paths['/users'].post.requestBody.content['application/json'].example).toEqual({ name: 'a' });
    expect(d.paths['/files'].post.requestBody.content['multipart/form-data'].schema.properties.f).toEqual({ type: 'string', format: 'binary' });
    expect(d.components.securitySchemes).toMatchObject({ bearerAuth: { type: 'http', scheme: 'bearer' }, basicAuth: { scheme: 'basic' } });
    const back = await importOpenApiText(r.text, 'x.json');
    expect(back.skipped).toEqual([]);
    const names = JSON.stringify(back.collections);
    expect(names).toContain('Get user');
    expect(names).toContain('Create user');
  });
  it('warns when a server is a variable without a value', () => {
    expect(exportOpenApi(tree).warnings.join('\n')).toMatch(/servers are \{\{variables\}\}/);
  });
});

describe('.http export', () => {
  it('writes REST Client blocks', () => {
    const r = exportHttpFile(tree);
    const t = r.text;
    expect(t).toContain('### Health\nGET https://shop.test/health');
    expect(t).toContain('### Users / Get user\n# Gets a user.\nGET {{baseUrl}}/users/42?expand=org\nX-Trace: t\nAuthorization: Bearer {{token}}');
    expect(t).toContain('POST {{baseUrl}}/users\nAuthorization: Basic {{u}} {{p}}\nContent-Type: application/json\n\n{"name":"a"}');
    expect(t).toContain('Content-Disposition: form-data; name="f"; filename="a.png"\n\n< a.png');
    expect(t).toContain('X-REQUEST-TYPE: GraphQL\n\n{ me { id } }\n\n{"a":1}');
    expect(t).not.toContain('wss://');
    expect(r.count).toBe(5);
  });
});

describe('OpenAPI / .http export: URL audit', () => {
  it('{{baseUrl}}/branches style URLs, full URLs, and query typed in the URL', () => {
    const f: ExportFolder = { name: 'F', folders: [], requests: [
      mk({ name: 'List branches', url: '{{baseUrl}}/branches?limit=10', params: [{ name: 'cursor', value: '' }] }),
      mk({ name: 'Get ticket', url: '{{baseUrl}}/branches/{{token}}/tickets/{{number}}' }),
      mk({ name: 'Root', url: 'https://countries.trevorblades.com/' }),
    ] };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const d = exportOpenApi(f, { baseUrl: 'http://localhost:3000' }).doc as Record<string, any>;
    expect(d.servers).toEqual([{ url: 'http://localhost:3000' }, { url: 'https://countries.trevorblades.com' }]);
    expect(Object.keys(d.paths)).toEqual(['/branches', '/branches/{token}/tickets/{number}', '/']);
    expect(d.paths['/branches'].get.parameters.map((p: { name: string }) => p.name)).toEqual(['limit', 'cursor']);
    const h = exportHttpFile(f).text;
    expect(h).toContain('GET {{baseUrl}}/branches?limit=10&cursor\n');
    expect(h).toContain('GET {{baseUrl}}/branches/{{token}}/tickets/{{number}}\n');
    expect(h).toContain('GET https://countries.trevorblades.com/\n');
  });
});
