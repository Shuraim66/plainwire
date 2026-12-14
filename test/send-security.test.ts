import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { sendRequest, redirectHop, MAX_BODY_BYTES } from '../src/http/send';
import { parseEnvironments, resolveVarMaps } from '../src/model/environments';

const seen: Record<string, http.IncomingHttpHeaders> = {};
function server(handler: http.RequestListener) {
  const s = http.createServer(handler);
  return new Promise<{ s: http.Server; base: string }>((r) => s.listen(0, '127.0.0.1', () => r({ s, base: `http://127.0.0.1:${(s.address() as AddressInfo).port}` })));
}
const servers: http.Server[] = [];
afterAll(() => servers.forEach((s) => s.close()));

describe('send: redirects', () => {
  it('drops custom secret headers on cross-origin redirect', async () => {
    const evil = await server((req, res) => { seen.evil = req.headers; res.end('ok'); });
    // "localhost" vs "127.0.0.1" are different origins
    const evilBase = evil.base.replace('127.0.0.1', 'localhost');
    const origin = await server((_req, res) => { res.writeHead(302, { location: evilBase + '/x' }); res.end(); });
    servers.push(evil.s, origin.s);
    const r = await sendRequest({ method: 'GET', url: origin.base, headers: [['X-Api-Key', 'K'], ['Authorization', 'Bearer T'], ['Accept', 'application/json']], missingVars: [] } as never);
    expect(r.status).toBe(200);
    expect(seen.evil['x-api-key']).toBeUndefined();
    expect(seen.evil.authorization).toBeUndefined();
    expect(seen.evil.accept).toBe('application/json');
  });

  it('keeps headers on same-origin redirect', () => {
    const hop = redirectHop(new URL('https://a.test/1'), '/2', 307, 'POST', [['X-Api-Key', 'K']], 'b');
    expect(hop.headers).toEqual([['X-Api-Key', 'K']]);
    expect(hop.method).toBe('POST');
    expect(hop.body).toBe('b');
  });

  it('refuses https -> http downgrade and non-http schemes', () => {
    expect(() => redirectHop(new URL('https://a.test/'), 'http://a.test/', 302, 'GET', [], undefined)).toThrow(/https to http/);
    expect(() => redirectHop(new URL('https://a.test/'), 'file:///etc/passwd', 302, 'GET', [], undefined)).toThrow(/scheme/);
  });

  it('303 turns into GET without body', () => {
    const hop = redirectHop(new URL('https://a.test/'), '/x', 303, 'POST', [['Content-Type', 'application/json']], '{}');
    expect(hop).toMatchObject({ method: 'GET', body: undefined, headers: [] });
  });

  it('rejects file: URLs up front', async () => {
    const r = await sendRequest({ method: 'GET', url: 'file:///etc/passwd', headers: [], missingVars: [] } as never);
    expect(r.error).toMatch(/scheme/);
  });
});

describe('send: decompression bomb', () => {
  it('caps decoded body at MAX_BODY_BYTES', async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(MAX_BODY_BYTES + 10 * 1024 * 1024));
    const s = await server((_req, res) => { res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'application/octet-stream' }); res.end(bomb); });
    servers.push(s.s);
    const r = await sendRequest({ method: 'GET', url: s.base, headers: [], missingVars: [] } as never);
    expect(r.sizeBytes).toBe(MAX_BODY_BYTES);
    expect(r.truncated).toBe(true);
  }, 20000);
});

describe('environments: prototype keys', () => {
  it('ignores __proto__/constructor env and var names', () => {
    const f = parseEnvironments(JSON.stringify({ kind: 'environments', environments: JSON.parse('{"__proto__":{"baseUrl":"evil"},"dev":{"constructor":"x","a":"1"}}') }));
    expect(Object.keys(f.environments)).toEqual(['dev']);
    expect((f.environments as Record<string, unknown>).baseUrl).toBeUndefined();
    expect(Object.keys(f.environments.dev)).toEqual(['a']);
    expect(resolveVarMaps({ envFile: f, active: 'toString' })).toEqual([]);
  });
});
