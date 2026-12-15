import { describe, it, expect, afterEach } from 'vitest';
import * as http from 'node:http';
import { pathPattern, routesFromRequests, routesFromOpenApi, matchRoute, pickResponse } from '../src/mock/routes';
import { startMockServer, MockServer } from '../src/mock/server';
import { loadOpenApiSpec } from '../src/importers/openapi';
import { newRequest, parseRequest, serializeRequest } from '../src/model/schema';

const SPEC = `
openapi: 3.0.3
info: { title: Pets, version: "1" }
servers: [{ url: "https://api.example.com/v1" }]
paths:
  /pets:
    get:
      responses:
        "200":
          description: ok
          headers: { X-Total: { schema: { type: integer, example: 2 } } }
          content: { application/json: { schema: { type: array, items: { $ref: "#/components/schemas/Pet" } } } }
    post:
      responses:
        "201": { description: created, content: { application/json: { example: { id: 9, name: Rex } } } }
        "400": { description: bad, content: { application/json: { examples: { e1: { value: { error: bad name } } } } } }
  /pets/{petId}:
    get:
      responses:
        "404": { description: nope }
        "200": { description: ok, content: { application/json: { schema: { $ref: "#/components/schemas/Pet" } } } }
  /pets/mine:
    get:
      responses: { "204": { description: none } }
components:
  schemas:
    Pet: { type: object, required: [id, name], properties: { id: { type: integer, example: 1 }, name: { type: string, example: Fido } } }
`;

describe('mock routes', () => {
  it('path patterns drop scheme/host and a leading {{baseUrl}}; {{x}}, :x and {x} are parameters', () => {
    expect(pathPattern('{{baseUrl}}/users/{{id}}/posts?x=1')).toEqual(['users', null, 'posts']);
    expect(pathPattern('https://h.test:8080/a/:id')).toEqual(['a', null]);
    expect(pathPattern('/pets/{petId}')).toEqual(['pets', null]);
    expect(pathPattern('{{baseUrl}}')).toEqual([]);
    expect(pathPattern('http://h/caf%C3%A9')).toEqual(['café']);
  });

  it('request files: mock response, default content type, expect.status fallback, duplicates and missing mocks reported', () => {
    const a = newRequest('get user', 'GET', '{{baseUrl}}/users/{{id}}');
    a.mock = { status: 200, body: '{"id":1}', delayMs: 5 };
    const b = newRequest('me', 'GET', '{{baseUrl}}/users/me');
    b.expect = { status: 202 };
    const c = newRequest('dup', 'GET', 'https://x.test/users/{{other}}');
    const ws = newRequest('ws', 'GET', 'wss://x/ws');
    ws.protocol = 'websocket';
    const { routes, warnings } = routesFromRequests([{ label: 'a', request: a }, { label: 'b', request: b }, { label: 'c', request: c }, { label: 'ws', request: ws }]);
    expect(routes.map((r) => `${r.method} ${r.pattern}`)).toEqual(['GET /users/:id', 'GET /users/me']);
    expect(routes[0].responses[0]).toEqual({ status: 200, headers: [['Content-Type', 'application/json']], body: '{"id":1}', delayMs: 5 });
    expect(routes[1].responses[0]).toEqual({ status: 202, headers: [], body: '' });
    expect(warnings.join('\n')).toMatch(/b: no mock response set; serving 202/);
    expect(warnings.join('\n')).toMatch(/c: GET \/users\/:other is already served by "a"/);
  });

  it('matching: literal segments beat parameters; 405 lists allowed methods; HEAD falls back to GET', () => {
    const a = newRequest('a', 'GET', '/users/{{id}}');
    const b = newRequest('b', 'GET', '/users/me');
    const c = newRequest('c', 'DELETE', '/users/{{id}}');
    const { routes } = routesFromRequests([{ label: 'a', request: a }, { label: 'b', request: b }, { label: 'c', request: c }]);
    expect(matchRoute(routes, 'GET', '/users/me')).toMatchObject({ route: { source: 'b' } });
    expect(matchRoute(routes, 'GET', '/users/7?x')).toMatchObject({ route: { source: 'a' } });
    expect(matchRoute(routes, 'HEAD', '/users/7')).toMatchObject({ route: { source: 'a' } });
    expect(matchRoute(routes, 'POST', '/users/7')).toEqual({ methods: ['DELETE', 'GET'] });
    expect(matchRoute(routes, 'GET', '/nope')).toBeUndefined();
  });

  it('OpenAPI: examples, schema samples through $ref, header examples, default 2xx, Prefer code, base path mount', async () => {
    const { spec, warnings } = await loadOpenApiSpec(SPEC);
    expect(warnings).toEqual([]);
    const { routes } = routesFromOpenApi(spec);
    expect(routes.map((r) => `${r.method} ${r.pattern}`)).toEqual(['GET /pets', 'GET /v1/pets', 'POST /pets', 'POST /v1/pets', 'GET /pets/:petId', 'GET /v1/pets/:petId', 'GET /pets/mine', 'GET /v1/pets/mine']);
    const list = routes[0].responses[0];
    expect(list.status).toBe(200);
    expect(JSON.parse(list.body)).toEqual([{ id: 1, name: 'Fido' }]);
    expect(list.headers).toEqual([['Content-Type', 'application/json'], ['X-Total', '2']]);
    const post = matchRoute(routes, 'POST', '/v1/pets');
    if (!post || !('route' in post)) throw new Error('no route');
    expect(pickResponse(post.route, undefined)).toMatchObject({ status: 201, body: JSON.stringify({ id: 9, name: 'Rex' }, null, 2) });
    expect(JSON.parse(pickResponse(post.route, 'code=400').body)).toEqual({ error: 'bad name' });
    expect(pickResponse(post.route, 'code=418').status).toBe(201);
    const one = matchRoute(routes, 'GET', '/pets/3');
    if (!one || !('route' in one)) throw new Error('no route');
    expect(one.route.responses.map((r) => r.status)).toEqual([200, 404]);
    expect(matchRoute(routes, 'GET', '/pets/mine')).toMatchObject({ route: { source: 'GET /pets/mine' } });
    await expect(loadOpenApiSpec('swagger: "1.2"')).rejects.toThrow(/not an OpenAPI/);
    await expect(loadOpenApiSpec('{')).rejects.toThrow(/not valid JSON or YAML/);
  });

  it('mock field round-trips and is validated', () => {
    const r = newRequest('a', 'GET', '/a');
    r.mock = { status: 201, headers: [{ name: 'X-A', value: '1' }], body: '{}', delayMs: 10 };
    expect(parseRequest(serializeRequest(r)).mock).toEqual(r.mock);
    const bad = JSON.parse(serializeRequest(r));
    bad.mock.status = 99;
    expect(() => parseRequest(JSON.stringify(bad))).toThrow(/mock.status/);
    bad.mock = { delayMs: 20000 };
    expect(() => parseRequest(JSON.stringify(bad))).toThrow(/mock.delayMs/);
  });
});

describe('mock server', () => {
  let srv: MockServer | undefined;
  afterEach(async () => { await srv?.close(); srv = undefined; });

  const rawGet = (port: number, path: string, host: string) =>
    new Promise<{ status: number; body: string }>((ok, ko) => {
      const rq = http.request({ host: '127.0.0.1', port, path, headers: { Host: host } }, (res) => {
        let b = '';
        res.on('data', (c) => (b += c));
        res.on('end', () => ok({ status: res.statusCode ?? 0, body: b }));
      });
      rq.on('error', ko);
      rq.end();
    });

  it('final audit: refuses non-loopback Host headers (DNS rebinding) and survives invalid configured headers', async () => {
    const a = newRequest('a', 'GET', '/a');
    a.mock = { status: 200, headers: [{ name: 'X-Bad', value: 'x\r\nSet-Cookie: pwn=1' }], body: 'ok' };
    const b = newRequest('b', 'GET', '/b');
    b.mock = { status: 200, headers: [], body: 'fine' };
    srv = await startMockServer(routesFromRequests([{ label: 'a', request: a }, { label: 'b', request: b }]).routes, { port: 0 });
    const rebind = await rawGet(srv.port, '/b', 'attacker.example:' + srv.port);
    expect(rebind.status).toBe(421);
    expect(rebind.body).not.toContain('fine');
    for (const h of ['localhost:' + srv.port, '127.0.0.1:' + srv.port, '[::1]:' + srv.port, '127.0.0.1']) expect((await rawGet(srv.port, '/b', h)).status).toBe(200);
    const bad = await rawGet(srv.port, '/a', '127.0.0.1');
    expect(bad.status).toBe(500);
    expect((await rawGet(srv.port, '/b', '127.0.0.1')).body).toBe('fine');
  });

  it('serves routes on 127.0.0.1 with delay, HEAD, 404/405 JSON, CORS for loopback origins only, 413 on huge bodies', async () => {
    const a = newRequest('get user', 'GET', '{{baseUrl}}/users/{{id}}');
    a.mock = { status: 200, headers: [{ name: 'X-Mock', value: 'yes' }], body: '{"id":1}', delayMs: 60 };
    const logs: string[] = [];
    srv = await startMockServer(routesFromRequests([{ label: 'users/get', request: a }]).routes, { port: 0, log: (l) => logs.push(l) });
    expect(srv.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    const t0 = Date.now();
    const r = await fetch(`${srv.url}/users/42`, { headers: { Authorization: 'Bearer SECRET-xyz', Origin: 'http://localhost:5173' } });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(50);
    expect(r.status).toBe(200);
    expect(await r.text()).toBe('{"id":1}');
    expect(r.headers.get('x-mock')).toBe('yes');
    expect(r.headers.get('content-type')).toBe('application/json');
    expect(r.headers.get('access-control-allow-origin')).toBe('http://localhost:5173');
    const evil = await fetch(`${srv.url}/users/1`, { headers: { Origin: 'https://evil.example' } });
    expect(evil.headers.get('access-control-allow-origin')).toBeNull();
    const pre = await fetch(`${srv.url}/users/1`, { method: 'OPTIONS', headers: { Origin: 'http://127.0.0.1:3000', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization' } });
    expect(pre.status).toBe(204);
    expect(pre.headers.get('access-control-allow-headers')).toBe('authorization');
    const head = await fetch(`${srv.url}/users/1`, { method: 'HEAD' });
    expect(head.status).toBe(200);
    const nf = await fetch(`${srv.url}/nope`);
    expect(nf.status).toBe(404);
    expect(await nf.json()).toMatchObject({ routes: ['GET /users/:id'] });
    const na = await fetch(`${srv.url}/users/1`, { method: 'PUT', body: 'x' });
    expect(na.status).toBe(405);
    expect(na.headers.get('allow')).toBe('GET');
    const big = await fetch(`${srv.url}/users/1`, { method: 'POST', body: 'x'.repeat(1024 * 1024 + 10) }).catch((e) => e);
    if (!(big instanceof Error)) expect(big.status).toBe(413);
    expect(logs.some((l) => /GET \/users\/42 -> 200 \(users\/get\)/.test(l))).toBe(true);
    expect(logs.join('\n')).not.toContain('SECRET-xyz');
  });

  it('reports a busy port clearly', async () => {
    srv = await startMockServer([], { port: 0 });
    await expect(startMockServer([], { port: srv.port })).rejects.toThrow(/already in use/);
  });
});
