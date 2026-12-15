import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';
import { autoHeaders, AutoHeader, PLAINWIRE_USER_AGENT } from '../src/http/autoHeaders';
import { newRequest, ApiRequest } from '../src/model/schema';
import { sendRequest } from '../src/http/send';
import * as http from 'http';
import { AddressInfo } from 'net';

const get = (rows: AutoHeader[], n: string) => rows.find((r) => r.name.toLowerCase() === n.toLowerCase());
const names = (rows: AutoHeader[]) => rows.map((r) => r.name);
function mk(p: Partial<ApiRequest> = {}): ApiRequest {
  return { ...newRequest('t', 'GET', 'https://api.example.com:8443/v1/x?q=1'), ...p };
}

describe('autoHeaders: computed values', () => {
  it('GET with no body: what Node fetch + Plainwire add, no Content-Type/Length', () => {
    const rows = autoHeaders(mk(), []);
    expect(names(rows)).toEqual(['Host', 'User-Agent', 'Accept', 'Accept-Encoding', 'Accept-Language', 'Sec-Fetch-Mode', 'Connection']);
    expect(get(rows, 'host')!.value).toBe('api.example.com:8443');
    expect(get(rows, 'user-agent')!.value).toBe(PLAINWIRE_USER_AGENT);
    expect(get(rows, 'accept')!.value).toBe('*/*');
    expect(get(rows, 'accept-encoding')!.value).toBe('gzip, deflate');
    expect(get(rows, 'connection')!.value).toBe('keep-alive');
    expect(rows.some((r) => r.overridden)).toBe(false);
  });

  it('Host comes from the substituted URL; default port is omitted', () => {
    const rows = autoHeaders(mk({ url: '{{base}}/x' }), [{ base: 'https://h.example.org:443' }]);
    expect(get(rows, 'host')!.value).toBe('h.example.org');
  });

  it('Content-Type follows the body type; Content-Length is calculated at send', () => {
    const cases: [ApiRequest['body'], string][] = [
      [{ type: 'json', content: '{"a":1}' }, 'application/json'],
      [{ type: 'xml', content: '<a/>' }, 'application/xml'],
      [{ type: 'text', content: 'x' }, 'text/plain'],
      [{ type: 'graphql', content: '{ a }' }, 'application/json'],
      [{ type: 'binary', file: 'a.bin' }, 'application/octet-stream'],
      [{ type: 'form-urlencoded', form: [{ name: 'a', value: '1' }] }, 'application/x-www-form-urlencoded;charset=UTF-8'],
      [{ type: 'form-data', form: [{ name: 'a', value: '1' }] }, 'multipart/form-data; boundary=<generated when the request is sent>'],
    ];
    for (const [body, ct] of cases) {
      const rows = autoHeaders(mk({ method: 'POST', body }), []);
      expect(get(rows, 'content-type')?.value, body.type).toBe(ct);
      expect(get(rows, 'content-length')?.value, body.type).toBe('<calculated when the request is sent>');
    }
  });

  it('POST/PUT/PATCH without a body send Content-Length: 0; DELETE does not', () => {
    for (const m of ['POST', 'PUT', 'PATCH'] as const) expect(get(autoHeaders(mk({ method: m }), []), 'content-length')?.value).toBe('0');
    expect(get(autoHeaders(mk({ method: 'DELETE' }), []), 'content-length')).toBeUndefined();
    expect(get(autoHeaders(mk({ method: 'DELETE', body: { type: 'json', content: '' } }), []), 'content-length')).toBeUndefined();
  });

  it('Authorization from the Auth tab is masked', () => {
    const basic = get(autoHeaders(mk({ auth: { type: 'basic', username: 'u', password: 'hunter2' } }), []), 'authorization')!;
    expect(basic.value).toMatch(/^Basic •+$/);
    const bearer = get(autoHeaders(mk({ auth: { type: 'bearer', token: '{{tok}}' } }), [{ tok: 'SECRET-TOKEN' }]), 'authorization')!;
    expect(bearer.value).toMatch(/^Bearer •+$/);
    const all = JSON.stringify([basic, bearer]);
    expect(all).not.toContain('hunter2');
    expect(all).not.toContain('SECRET');
    expect(all).not.toContain(Buffer.from('u:hunter2').toString('base64'));
  });

  it('AWS SigV4 rows match what signAwsV4 adds (session token, S3 payload hash)', () => {
    const aws = (service: string, sessionToken?: string) => names(autoHeaders(mk({ auth: { type: 'awsv4', accessKeyId: 'AK', secretAccessKey: 'SK', region: 'us-east-1', service, ...(sessionToken ? { sessionToken } : {}) } }), [])).slice(7);
    expect(aws('execute-api')).toEqual(['Authorization', 'X-Amz-Date']);
    expect(aws('s3', 'T')).toEqual(['Authorization', 'X-Amz-Date', 'X-Amz-Security-Token', 'X-Amz-Content-Sha256']);
  });

  it('Cookie from the jar is listed with values masked', () => {
    const c = get(autoHeaders(mk(), [], { cookieHeader: 'sid=abc123; theme=dark' }), 'cookie')!;
    expect(c.value).toBe('sid=••••••; theme=••••••');
    expect(get(autoHeaders(mk(), []), 'cookie')).toBeUndefined();
  });

  it('Socket.IO and gRPC have no auto list; WebSocket lists its handshake headers', () => {
    expect(autoHeaders(mk({ protocol: 'socketio', url: 'http://x' }), [])).toEqual([]);
    expect(autoHeaders(mk({ protocol: 'grpc', url: 'grpc://x' }), [])).toEqual([]);
    expect(autoHeaders(mk({ protocol: 'websocket', url: 'wss://x' }), []).map((r) => r.name)).toEqual(['Host', 'Connection', 'Upgrade', 'Sec-WebSocket-Version', 'Sec-WebSocket-Key']);
  });
});

describe('autoHeaders: explicit headers override (no duplicates)', () => {
  const hdr = (name: string, value: string, enabled = true) => ({ name, value, enabled });

  it('a header in the Headers tab marks the auto one overridden (case-insensitive), listed once', () => {
    const rows = autoHeaders(mk({ method: 'POST', body: { type: 'json', content: '{}' }, headers: [hdr('user-agent', 'mine/1'), hdr('ACCEPT', 'application/json'), hdr('Content-Type', 'application/vnd.x+json')] }), []);
    for (const n of ['User-Agent', 'Accept', 'Content-Type']) {
      expect(rows.filter((r) => r.name === n)).toHaveLength(1);
      expect(get(rows, n)!.overridden).toBe(true);
    }
    expect(get(rows, 'content-type')!.value).toBe('application/json'); // what would have been sent
    expect(get(rows, 'accept-encoding')!.overridden).toBeUndefined();
  });

  it('a disabled header does not override', () => {
    expect(get(autoHeaders(mk({ headers: [hdr('User-Agent', 'x', false)] }), []), 'user-agent')!.overridden).toBeUndefined();
  });

  it('Basic/Bearer/Digest: your Authorization wins; OAuth2 and AWS replace yours', () => {
    const withAuth = (auth: ApiRequest['auth']) => get(autoHeaders(mk({ auth, headers: [hdr('Authorization', 'Custom x')] }), []), 'authorization')!;
    expect(withAuth({ type: 'basic', username: 'u', password: 'p' }).overridden).toBe(true);
    expect(withAuth({ type: 'bearer', token: 't' }).overridden).toBe(true);
    expect(withAuth({ type: 'digest', username: 'u', password: 'p' }).overridden).toBe(true);
    const o = withAuth({ type: 'oauth2', grant: 'client_credentials', tokenUrl: 'https://t', clientId: 'c', clientSecret: 's', clientAuth: 'basic' });
    expect(o.overridden).toBeUndefined();
    expect(o.note).toMatch(/replaces your Authorization/);
    const a = withAuth({ type: 'awsv4', accessKeyId: 'a', secretAccessKey: 's', region: 'r', service: 'execute-api' });
    expect(a.overridden).toBeUndefined();
  });

  it('an explicit Host is noted as not sent (fetch uses the URL host)', () => {
    const h = get(autoHeaders(mk({ headers: [hdr('Host', 'other.example')] }), []), 'host')!;
    expect(h.value).toBe('api.example.com:8443');
    expect(h.overridden).toBeUndefined();
    expect(h.note).toMatch(/not sent/);
  });

  it('an explicit Content-Length overrides, with a warning', () => {
    const cl = get(autoHeaders(mk({ method: 'POST', body: { type: 'text', content: 'abc' }, headers: [hdr('Content-Length', '3')] }), []), 'content-length')!;
    expect(cl.overridden).toBe(true);
    expect(cl.note).toMatch(/must match/);
  });
});

describe('autoHeaders matches the wire (sendRequest to a local server)', () => {
  it('every listed header is sent with the listed value, and nothing else is added', async () => {
    let seen: string[] = [];
    const srv = http.createServer((q, r) => { seen = q.rawHeaders; q.resume(); q.on('end', () => r.end('ok')); });
    await new Promise<void>((res) => srv.listen(0, '127.0.0.1', res));
    try {
      const url = `http://127.0.0.1:${(srv.address() as AddressInfo).port}/p`;
      const req = mk({ method: 'POST', url, body: { type: 'json', content: '{"a":1}' }, headers: [{ name: 'X-Mine', value: '1' }] });
      const { buildRequest } = await import('../src/http/build');
      const res = await sendRequest(buildRequest(req, []));
      expect(res.error).toBeUndefined();
      const wire = new Map<string, string>();
      for (let i = 0; i < seen.length; i += 2) wire.set(seen[i].toLowerCase(), seen[i + 1]);
      const rows = autoHeaders(req, []);
      for (const r of rows) {
        expect(wire.has(r.name.toLowerCase()), r.name).toBe(true);
        if (!r.value.startsWith('<')) expect(wire.get(r.name.toLowerCase()), r.name).toBe(r.value);
      }
      const listed = new Set([...rows.map((r) => r.name.toLowerCase()), 'x-mine']);
      expect([...wire.keys()].filter((k) => !listed.has(k))).toEqual([]);
      expect(wire.get('content-length')).toBe('7');
    } finally {
      srv.close();
    }
  });
});

it('PLAINWIRE_USER_AGENT carries the package.json version', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
  expect(PLAINWIRE_USER_AGENT).toBe(`Plainwire/${pkg.version}`);
});
