import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { evaluateCaptures } from '../src/assert/capture';
import { Capture, FormatError, newRequest, parseCaptures, parseRequest, serializeRequest } from '../src/model/schema';
import { runCollection } from '../src/runner/runner';
import { sendRequest } from '../src/http/send';
import { Redactor } from '../src/security/redact';
import { VarMap } from '../src/model/variables';

type Case = { name: string; response: { status: number; headers: [string, string][]; body: string; error?: string }; capture: Capture[]; vars: VarMap; secrets: string[]; passed: boolean; checks: unknown[] };
const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'parity', 'captures.json'), 'utf8')) as { cases: Case[]; invalid: { capture: unknown; error: string }[] };

describe('parity: captures.json', () => {
  it.each(fx.cases.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    const caps = parseCaptures(c.capture)!;
    const r = evaluateCaptures(caps, { status: c.response.status, headers: c.response.headers, bodyText: c.response.body, timeMs: 1, error: c.response.error });
    expect(r.vars).toEqual(c.vars);
    expect(r.secrets).toEqual(c.secrets);
    expect(r.passed).toBe(c.passed);
    expect(r.checks).toEqual(c.checks);
  });
  it.each(fx.invalid.map((c) => [c.error, c] as const))('rejects: %s', (msg, c) => {
    expect(() => parseCaptures(c.capture)).toThrow(FormatError);
    expect(() => parseCaptures(c.capture)).toThrow(msg);
  });
  it('round-trips through the request file in stable key order', () => {
    const req = newRequest('login', 'POST', 'http://x');
    req.capture = [{ var: 'tok', source: 'json', path: '$.t', secret: true }, { var: 'id', source: 'header', name: 'X-Id' }, { var: 's', source: 'status' }];
    const text = serializeRequest(req);
    expect(text).toContain('"capture": [\n    {\n      "var": "tok",\n      "source": "json",\n      "path": "$.t",\n      "secret": true');
    expect(parseRequest(text).capture).toEqual(req.capture);
    expect(parseRequest(serializeRequest(newRequest('n'))).capture).toBeUndefined();
  });
});

describe('chaining in the collection runner (local server)', () => {
  let srv: http.Server;
  let base = '';
  const seen: { url: string; auth?: string }[] = [];
  beforeAll(async () => {
    srv = http.createServer((q, s) => {
      seen.push({ url: q.url ?? '', auth: q.headers.authorization });
      if (q.url === '/login') {
        s.setHeader('X-Session-Id', 'sess-777');
        s.setHeader('Content-Type', 'application/json');
        s.end(JSON.stringify({ access_token: 'SECRET-TOKEN-123', user: { id: 7 } }));
      } else if (q.url?.startsWith('/users/')) {
        s.setHeader('Content-Type', 'application/json');
        s.end(JSON.stringify({ ok: q.headers.authorization === 'Bearer SECRET-TOKEN-123', echo: q.headers.authorization }));
      } else {
        s.statusCode = 404;
        s.end('{}');
      }
    });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(() => srv.close());

  const login = () => {
    const r = newRequest('login', 'POST', '{{base}}/login');
    r.capture = [{ var: 'token', source: 'json', path: '$.access_token' }, { var: 'uid', source: 'json', path: '$.user.id' }, { var: 'sid', source: 'header', name: 'x-session-id', secret: true }];
    return r;
  };
  const me = () => {
    const r = newRequest('me', 'GET', '{{base}}/users/{{uid}}?s={{sid}}');
    r.auth = { type: 'bearer', token: '{{token}}' };
    r.expect = { assertions: [{ source: 'json', path: '$.ok', op: 'equals', value: true }] };
    return r;
  };

  it('later requests use captured values; secrets masked in every result string', async () => {
    seen.length = 0;
    const captured: VarMap = {};
    const red = new Redactor();
    const sum = await runCollection([{ label: 'login', file: 'a', request: login() }, { label: 'me', file: 'b', request: me() }], [{ base }], sendRequest, { captured, redactor: red });
    expect(sum.passed).toBe(2);
    expect(seen[1]).toEqual({ url: '/users/7?s=sess-777', auth: 'Bearer SECRET-TOKEN-123' });
    expect(captured).toEqual({ token: 'SECRET-TOKEN-123', uid: '7', sid: 'sess-777' });
    const out = JSON.stringify(sum);
    expect(out).not.toContain('SECRET-TOKEN-123');
    expect(out).not.toContain('sess-777');
    expect(out).toContain('capture {{token}} from json $.access_token');
    expect(sum.results[1].url).toContain('<masked>');
  });

  it('a failed capture fails the item and the dependent request is not sent (unresolved)', async () => {
    seen.length = 0;
    const bad = login();
    bad.url = '{{base}}/nope';
    const sum = await runCollection([{ label: 'login', file: 'a', request: bad }, { label: 'me', file: 'b', request: me() }], [{ base }], sendRequest, {});
    expect(sum.results.map((r) => r.passed)).toEqual([false, false]);
    expect(sum.results[0].message).toMatch(/capture \{\{token\}\}/);
    expect(sum.results[1].message).toMatch(/\{\{uid\}\}/);
    expect(seen).toHaveLength(1);
  });

  it('captured values override file variables, and a fresh run starts empty', async () => {
    const sum = await runCollection([{ label: 'login', file: 'a', request: login() }, { label: 'me', file: 'b', request: me() }], [{ base, token: 'stale', uid: '1' }], sendRequest, {});
    expect(sum.passed).toBe(2);
  });

  it('beforeSend sees captured values and can block a request (host re-check)', async () => {
    seen.length = 0;
    const hop = newRequest('hop', 'GET', '{{next}}/users/1');
    const first = newRequest('first', 'POST', '{{base}}/login');
    first.capture = [{ var: 'next', source: 'header', name: 'x-session-id' }];
    const calls: string[] = [];
    const sum = await runCollection([{ label: 'first', file: 'a', request: first }, { label: 'hop', file: 'b', request: hop }], [{ base }], sendRequest, {
      beforeSend: async (req, maps) => {
        calls.push(req.name);
        return req.name === 'hop' && maps[0].next === 'sess-777' ? 'Not sent: host not confirmed' : undefined;
      },
    });
    expect(calls).toEqual(['first', 'hop']);
    expect(sum.results[1]).toMatchObject({ passed: false, message: 'Not sent: host not confirmed' });
    expect(seen).toHaveLength(1);
  });
});
