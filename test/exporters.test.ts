import { describe, it, expect } from 'vitest';
import { exportHttpFile, exportOpenApi, exportPostman, ExportFolder } from '../src/exporters/export';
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
