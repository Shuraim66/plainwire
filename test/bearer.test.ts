import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { bearerHeaderValue, buildRequest, headerProblem, normalizeAuthorizationValue } from '../src/http/build';
import { importOpenApiText } from '../src/importers/openapi';
import { newRequest } from '../src/model/schema';

const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'parity', 'bearer.json'), 'utf8')) as { cases: { prefix: string; token: string; want: string }[] };

describe('Bearer normalization (parity with the Go CLI: build.BearerHeaderValue)', () => {
  it.each(golden.cases.map((c) => [c.prefix, c.token, c.want] as const))('prefix %j token %j -> %j', (prefix, token, want) => {
    expect(bearerHeaderValue(prefix, token)).toBe(want);
  });
  it('token variable resolving to "Bearer abc" is sent once-prefixed', () => {
    const r = newRequest('r', 'GET', 'http://x/');
    r.auth = { type: 'bearer', token: '{{TOKEN}}' };
    expect(buildRequest(r, [{ TOKEN: 'Bearer abc' }]).headers).toContainEqual(['Authorization', 'Bearer abc']);
    expect(buildRequest(r, [{ TOKEN: 'abc' }]).headers).toContainEqual(['Authorization', 'Bearer abc']);
    expect(buildRequest(r, [{ TOKEN: 'bearer abc' }]).headers).toContainEqual(['Authorization', 'bearer abc']);
  });
});

describe('OpenAPI security imports as Auth Bearer, not a raw Authorization header', () => {
  const spec = (scheme: object) => JSON.stringify({
    openapi: '3.0.3', info: { title: 'T', version: '1' }, servers: [{ url: 'http://localhost:8080' }],
    components: { securitySchemes: { BearerAuth: scheme } }, security: [{ BearerAuth: [] }],
    paths: { '/me': { get: { responses: { 200: { description: 'ok' } } } } },
  });
  it('http bearer', async () => {
    const r = await importOpenApiText(spec({ type: 'http', scheme: 'bearer' }), 'a.json');
    const req = r.collections[0].requests[0];
    expect(req.auth).toEqual({ type: 'bearer', token: '{{BEARER_AUTH_TOKEN}}' });
    expect(req.headers.find((h) => /authorization/i.test(h.name))).toBeUndefined();
  });
  it('apiKey in header "Authorization" (swaggo style)', async () => {
    const r = await importOpenApiText(spec({ type: 'apiKey', in: 'header', name: 'Authorization' }), 'a.json');
    const req = r.collections[0].requests[0];
    expect(req.auth.type).toBe('bearer');
    expect(req.headers.find((h) => /authorization/i.test(h.name))).toBeUndefined();
    expect(buildRequest(req, [{ baseUrl: 'http://x', BEARER_AUTH: 'Bearer t0k' }]).headers).toContainEqual(['Authorization', 'Bearer t0k']);
    expect(buildRequest(req, [{ baseUrl: 'http://x', BEARER_AUTH: 't0k' }]).headers).toContainEqual(['Authorization', 'Bearer t0k']);
  });
  it('other apiKey headers stay headers', async () => {
    const r = await importOpenApiText(spec({ type: 'apiKey', in: 'header', name: 'X-API-Key' }), 'a.json');
    expect(r.collections[0].requests[0].headers).toContainEqual({ name: 'X-API-Key', value: '{{BEARER_AUTH}}' });
  });
});

const hgold = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'parity', 'headers.json'), 'utf8')) as { authorization: { value: string; want: string }[]; problems: { name: string; value: string; want: string }[] };

describe('raw headers: trim, Authorization bare-token normalization, friendly validation (parity with Go)', () => {
  it.each(hgold.authorization.map((c) => [c.value, c.want] as const))('Authorization %j -> %j', (value, want) => {
    expect(normalizeAuthorizationValue(value)).toBe(want);
    const r = newRequest('r', 'GET', 'http://x/');
    r.headers = [{ name: ' authorization ', value, enabled: true }];
    expect(buildRequest(r, []).headers).toEqual([['authorization', want]]);
  });
  it.each(hgold.problems.map((c) => [c.name, c.value, c.want] as const))('header %j: %j', (name, value, want) => {
    expect(headerProblem([[name, value]]) ?? '').toBe(want);
  });
  it('names and values are trimmed on build; auth tab is not overridden by a header that was only whitespace', () => {
    const r = newRequest('r', 'GET', 'http://x/');
    r.headers = [{ name: '  X-Key ', value: ' {{K}}\n', enabled: true }];
    expect(buildRequest(r, [{ K: 'v' }]).headers).toEqual([['X-Key', 'v']]);
  });
  it('sendRequest returns the friendly message, never the raw Headers.append error, and sends nothing', async () => {
    const { sendRequest } = await import('../src/http/send');
    const res = await sendRequest({ method: 'GET', url: 'http://127.0.0.1:9/', headers: [['Authorization: Bearer x', '']], missingVars: [] }, { proxy: null } as never);
    expect(res.ok).toBe(false);
    expect(res.error).toMatch(/^Header name "Authorization: Bearer x" is not valid/);
    expect(res.error).toMatch(/Auth tab > Bearer/);
    expect(res.error).not.toMatch(/Headers\.append/);
  });
});
