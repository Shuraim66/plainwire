import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { importPath, importPathAsync, detectKind } from '../src/importers';
import { writeImport } from '../src/importers/writer';
import { parseBru } from '../src/importers/bruno';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pw-imp-'));
const write = (p: string, s: string) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, s); };

describe('HAR import', () => {
  const har = { log: { version: '1.2', creator: { name: 'Firefox' }, entries: [
    { request: { method: 'POST', url: 'https://api.example.com/v1/users?page=2&q=a%20b', headers: [{ name: ':authority', value: 'x' }, { name: 'Host', value: 'api.example.com' }, { name: 'Authorization', value: 'Bearer har-SECRET-tok' }, { name: 'Content-Type', value: 'application/json' }, { name: 'sec-ch-ua', value: 'x' }], postData: { mimeType: 'application/json', text: '{"name":"a"}' } } },
    { request: { method: 'POST', url: 'https://api.example.com/graphql', headers: [], postData: { mimeType: 'application/json', text: '{"query":"{ me { id } }","variables":{"a":1}}' } } },
    { request: { method: 'POST', url: 'https://other.example/form', headers: [], postData: { mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'a', value: '1' }] } } },
    { request: { method: 'POST', url: 'https://other.example/up', headers: [{ name: 'Content-Type', value: 'multipart/form-data; boundary=x' }], postData: { mimeType: 'multipart/form-data', params: [{ name: 'f', fileName: 'a.png' }, { name: 't', value: 'v' }] } } },
    { request: { method: 'GET', url: 'data:text/plain,hi', headers: [] } },
  ] } };
  it('detects, groups by host, converts bodies, drops pseudo/sender/browser headers, moves secrets to .env', () => {
    const d = tmp();
    const f = path.join(d, 'cap.har');
    write(f, JSON.stringify(har));
    expect(detectKind(har)).toBe('har');
    const r = importPath(f);
    const root = r.collections[0];
    expect(root.folders.map((x) => x.name)).toEqual(['api.example.com', 'other.example']);
    const [u, g] = root.folders[0].requests;
    expect(u.url).toBe('https://api.example.com/v1/users');
    expect(u.params).toEqual([{ name: 'page', value: '2' }, { name: 'q', value: 'a b' }]);
    expect(u.headers.map((h) => h.name)).toEqual(['Authorization', 'Content-Type']);
    expect(u.body).toEqual({ type: 'json', content: '{"name":"a"}' });
    expect(g.body.type).toBe('graphql');
    expect(g.body.content).toBe('{ me { id } }');
    const [form, up] = root.folders[1].requests;
    expect(form.body).toEqual({ type: 'form-urlencoded', form: [{ name: 'a', value: '1' }] });
    expect(up.body.form).toEqual([{ name: 't', value: 'v' }]);
    expect(up.headers.find((h) => h.name.toLowerCase() === 'content-type')).toBeUndefined();
    expect(r.warnings.join('\n')).toMatch(/browser-only header/);
    expect(r.warnings.join('\n')).toMatch(/file part/);
    expect(r.skipped.join('\n')).toMatch(/1 entry/);
    const ws = tmp();
    writeImport(r, ws, path.join(ws, 'plainwire'));
    const all = fs.readdirSync(path.join(ws, 'plainwire'), { recursive: true }).map(String).filter((n) => n.endsWith('.json')).map((n) => fs.readFileSync(path.join(ws, 'plainwire', n), 'utf8')).join('\n');
    expect(all).not.toContain('har-SECRET-tok');
    expect(fs.readFileSync(path.join(ws, '.env'), 'utf8')).toContain('har-SECRET-tok');
  });
});

describe('Insomnia import', () => {
  const v4 = { _type: 'export', __export_format: 4, resources: [
    { _id: 'wrk_1', _type: 'workspace', name: 'Shop API' },
    { _id: 'env_base', _type: 'environment', parentId: 'wrk_1', name: 'Base', data: { base_url: 'https://shop.test' } },
    { _id: 'env_dev', _type: 'environment', parentId: 'env_base', name: 'Dev', data: { api_token: 'ins-SECRET', nested: { a: 1 } } },
    { _id: 'fld_1', _type: 'request_group', parentId: 'wrk_1', name: 'Orders', metaSortKey: 1 },
    { _id: 'req_1', _type: 'request', parentId: 'fld_1', name: 'List', method: 'GET', url: '{{ _.base_url }}/orders', parameters: [{ name: 'limit', value: '5' }, { name: 'x', value: '1', disabled: true }], headers: [{ name: 'X-Trace', value: "{% uuid 'v4' %}" }], authentication: { type: 'bearer', token: '{{ _.api_token }}' }, metaSortKey: 2 },
    { _id: 'req_2', _type: 'request', parentId: 'fld_1', name: 'Create', method: 'POST', url: '{{base_url}}/orders', body: { mimeType: 'application/json', text: '{"a":1}' }, authentication: { type: 'apikey', key: 'X-Key', value: 'k', addTo: 'header' }, metaSortKey: 1 },
    { _id: 'req_3', _type: 'request', parentId: 'wrk_1', name: 'Q', method: 'POST', url: '{{ _.base_url }}/gql', body: { mimeType: 'application/graphql', text: '{"query":"{ a }","variables":{"v":1}}' }, authentication: { type: 'oauth2' } },
    { _id: 'greq_1', _type: 'grpc_request', parentId: 'wrk_1', name: 'g' },
  ] };
  it('v4: folders, order, templates, auth, bodies, environments, honest reports', () => {
    const d = tmp();
    const f = path.join(d, 'insomnia.json');
    write(f, JSON.stringify(v4));
    const r = importPath(f);
    const ws = r.collections[0];
    expect(ws.name).toBe('Shop API');
    expect(ws.folders[0].requests.map((x) => x.name)).toEqual(['Create', 'List']);
    const list = ws.folders[0].requests[1];
    expect(list.url).toBe('{{base_url}}/orders');
    expect(list.params).toEqual([{ name: 'limit', value: '5' }, { name: 'x', value: '1', enabled: false }]);
    expect(list.auth).toEqual({ type: 'bearer', token: '{{api_token}}' });
    expect(ws.folders[0].requests[0].headers).toContainEqual({ name: 'X-Key', value: 'k' });
    expect(ws.requests[0].body).toEqual({ type: 'graphql', content: '{ a }', variables: '{\n  "v": 1\n}' });
    expect(r.environments).toEqual([{ name: 'Dev', vars: { base_url: 'https://shop.test', api_token: 'ins-SECRET', nested: '{"a":1}' }, unreadable: [] }]);
    const w = r.warnings.join('\n');
    expect(w).toMatch(/oauth2 auth is not imported/);
    expect(w).toMatch(/\{% uuid %\}/);
    expect(r.skipped.join('\n')).toMatch(/grpc_request/);
  });
  it('v5 YAML', async () => {
    const d = tmp();
    const f = path.join(d, 'insomnia.yaml');
    write(f, `type: collection.insomnia.rest/5.0
name: Y API
collection:
  - name: Users
    children:
      - url: "{{ _.host }}/users"
        name: Get users
        method: GET
        headers:
          - name: Accept
            value: application/json
  - url: wss://x/ws
    name: socket
    meta:
      id: ws-req_1
environments:
  name: Base
  data:
    host: https://y.test
  subEnvironments:
    - name: Prod
      data:
        host: https://prod.y.test
`);
    const r = await importPathAsync(f);
    expect(r.collections[0].name).toBe('Y API');
    expect(r.collections[0].folders[0].requests[0]).toMatchObject({ name: 'Get users', url: '{{host}}/users' });
    expect(r.environments).toEqual([{ name: 'Prod', vars: { host: 'https://prod.y.test' }, unreadable: [] }]);
    expect(r.skipped.join('\n')).toMatch(/streaming/);
  });
});

describe('Bruno import', () => {
  it('parses .bru, folders, seq order, params, auth, bodies, environments with secret names', () => {
    const d = tmp();
    write(path.join(d, 'bruno.json'), '{"version":"1","name":"Bru API","type":"collection"}');
    write(path.join(d, 'users', 'create.bru'), `meta {
  name: Create user
  type: http
  seq: 2
}

post {
  url: {{baseUrl}}/users/:org?x=1
  body: json
  auth: bearer
}

params:query {
  x: 1
  ~debug: true
}

params:path {
  org: acme
}

headers {
  Content-Type: application/json
}

auth:bearer {
  token: {{token}}
}

body:json {
  {
    "name": "a"
  }
}

script:pre-request {
  bru.setVar("a", 1)
}

docs {
  Creates a user.
}
`);
    write(path.join(d, 'users', 'list.bru'), `meta {
  name: List users
  type: http
  seq: 1
}

get {
  url: {{baseUrl}}/users
  body: multipartForm
  auth: basic
}

auth:basic {
  username: u
  password: p
}

body:multipart-form {
  file: @file(a.png)
  note: hi
}
`);
    write(path.join(d, 'g.bru'), `meta {
  name: Gql
  type: graphql
}

post {
  url: {{baseUrl}}/graphql
  body: graphql
  auth: none
}

body:graphql {
  { me { id } }
}

body:graphql:vars {
  {"a": 1}
}
`);
    write(path.join(d, 'users', 'folder.bru'), `auth {\n  mode: bearer\n}\n`);
    write(path.join(d, 'environments', 'Local.bru'), `vars {
  baseUrl: http://localhost:3000
  ~off: x
}
vars:secret [
  token
]
`);
    expect(parseBru('meta {\n  name: a\n}\n')[0]).toEqual({ name: 'meta', dict: [{ key: 'name', value: 'a', enabled: true }] });
    const r = importPath(d);
    const root = r.collections[0];
    expect(root.name).toBe('Bru API');
    expect(root.requests[0]).toMatchObject({ name: 'Gql', body: { type: 'graphql', content: '{ me { id } }', variables: '{"a": 1}' } });
    const users = root.folders[0];
    expect(users.requests.map((x) => x.name)).toEqual(['List users', 'Create user']);
    const c = users.requests[1];
    expect(c.url).toBe('{{baseUrl}}/users/{{org}}');
    expect(c.params).toEqual([{ name: 'x', value: '1' }, { name: 'debug', value: 'true', enabled: false }]);
    expect(c.pathParams).toEqual([{ name: 'org', value: 'acme' }]);
    expect(c.auth).toEqual({ type: 'bearer', token: '{{token}}' });
    expect(c.body).toEqual({ type: 'json', content: '{\n  "name": "a"\n}' });
    expect(c.docs).toBe('Creates a user.');
    expect(users.requests[0].auth).toEqual({ type: 'basic', username: 'u', password: 'p' });
    expect(users.requests[0].body.form).toEqual([{ name: 'file', value: 'a.png', type: 'file' }, { name: 'note', value: 'hi' }]);
    expect(r.environments).toEqual([{ name: 'Local', vars: { baseUrl: 'http://localhost:3000' }, unreadable: ['token'], secretKeys: ['token'] }]);
    const w = r.warnings.join('\n');
    expect(w).toMatch(/script:pre-request not converted/);
    expect(w).toMatch(/folder\.bru: folder\/collection-level/);
  });
});
