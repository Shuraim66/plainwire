// Dynamic variables (Window 1 item 7): {{$uuid}}, {{$guid}}, {{$timestamp}},
// {{$randomInt}}, {{$vu}}, {{$iteration}}, fresh per request. Parity: dynamic.json.
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DYNAMIC_NAMES, DYNAMIC_VARS, substitute } from '../src/model/variables';
import { describeVars, unresolvedVars } from '../src/model/varTokens';
import { buildRequest } from '../src/http/build';
import { toCurl } from '../src/curl';
import { newRequest } from '../src/model/schema';
import { runLoad } from '../src/load/engine';
import { sendRequest } from '../src/http/send';

const g = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'parity', 'dynamic.json'), 'utf8')) as {
  names: string[]; formats: { text: string; pattern: string }[]; unknown: string[]; userWins: { vars: Record<string, string>; text: string; want: string };
};

describe('dynamic variables (parity: dynamic.json)', () => {
  it('names', () => expect([...DYNAMIC_NAMES]).toEqual(g.names));
  it.each(g.formats)('%j', (c) => {
    const r = substitute(c.text, { base: 'x' }, DYNAMIC_VARS);
    expect(r.missing).toEqual([]);
    expect(r.text).toMatch(new RegExp(c.pattern));
  });
  it.each(g.unknown)('unknown {{%s}} stays unresolved (blocks the send like any unresolved variable)', (name) => {
    const r = substitute(`{{${name}}}`, DYNAMIC_VARS);
    expect(r.missing).toEqual([name]);
    expect(r.text).toBe(`{{${name}}}`);
  });
  it('a user variable of the same name wins', () => {
    expect(substitute(g.userWins.text, g.userWins.vars, DYNAMIC_VARS).text).toBe(g.userWins.want);
  });
  it('fresh per occurrence and per request: no two uuids equal', () => {
    const r = substitute('{{$uuid}} {{$uuid}} {{$guid}}', DYNAMIC_VARS).text.split(' ');
    expect(new Set(r).size).toBe(3);
    const many = new Set(Array.from({ length: 500 }, () => substitute('{{$uuid}}', DYNAMIC_VARS).text));
    expect(many.size).toBe(500);
  });
  it('$timestamp is now (Unix seconds)', () => {
    const t = Number(substitute('{{$timestamp}}', DYNAMIC_VARS).text);
    expect(Math.abs(t - Date.now() / 1000)).toBeLessThan(2);
  });
  it('$randomInt is an integer 0..1000', () => {
    for (let i = 0; i < 300; i++) {
      const n = Number(substitute('{{$randomInt}}', DYNAMIC_VARS).text);
      expect(Number.isInteger(n) && n >= 0 && n <= 1000).toBe(true);
    }
  });
  it('without the marker (exports) {{$uuid}} stays as text', () => {
    expect(substitute('{{$uuid}}').missing).toEqual(['$uuid']);
    const req = { ...newRequest('r', 'POST', 'https://api.example.com/pay'), headers: [{ name: 'Idempotency-Key', value: '{{$uuid}}', enabled: true }] } as never;
    expect(toCurl(req)).toContain("-H 'Idempotency-Key: {{$uuid}}'");
  });
  it('URL, headers, body and auth all resolve, freshly per build', () => {
    const req = { ...newRequest('r', 'POST', 'https://api.example.com/pay/{{$randomInt}}'), headers: [{ name: 'Idempotency-Key', value: '{{$uuid}}', enabled: true }],
      body: { type: 'json', content: '{"id":"{{$guid}}","at":{{$timestamp}}}' }, auth: { type: 'bearer', token: 'tok-{{$uuid}}' } } as never;
    const a = buildRequest(req, [DYNAMIC_VARS]);
    const b = buildRequest(req, [DYNAMIC_VARS]);
    expect(a.missingVars).toEqual([]);
    expect(a.url).toMatch(/\/pay\/\d+$/);
    const key = (x: typeof a) => x.headers.find(([k]) => k === 'Idempotency-Key')![1];
    expect(key(a)).not.toBe(key(b));
    expect(JSON.parse(a.body as string).id).toMatch(/^[0-9a-f-]{36}$/);
    expect(a.headers.find(([k]) => k === 'Authorization')![1]).toMatch(/^Bearer tok-[0-9a-f-]{36}$/);
  });
  it('the editor shows dynamic variables as resolved (not as unresolved)', () => {
    expect(unresolvedVars(['{{$uuid}} {{$nope}}'], DYNAMIC_VARS)).toEqual(['$nope']);
    expect(describeVars(['$uuid'], DYNAMIC_VARS)[0]).toMatchObject({ resolved: true, secret: false });
  });
});

describe('dynamic variables in a load run', () => {
  const seen: { key: string; vu: string; it: string }[] = [];
  const srv = http.createServer((req, res) => {
    seen.push({ key: String(req.headers['idempotency-key']), vu: String(req.headers['x-vu']), it: String(req.headers['x-iteration']) });
    res.end('ok');
  });
  let base = '';
  beforeAll(async () => {
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
  });
  afterAll(() => srv.close());
  it('Idempotency-Key {{$uuid}} is unique per request; {{$vu}} 1..N; {{$iteration}} counts per VU', async () => {
    const request = { ...newRequest('pay', 'POST', '{{base}}/pay'), headers: [
      { name: 'Idempotency-Key', value: '{{$uuid}}', enabled: true }, { name: 'X-VU', value: '{{$vu}}', enabled: true }, { name: 'X-Iteration', value: '{{$iteration}}', enabled: true }] } as never;
    const rep = await runLoad([{ file: 'pay', label: 'pay', request }], { maps: [{ base }], send: sendRequest, allowedOrigins: [base], vus: 3, durationSeconds: 30, rps: 0, iterations: 30 });
    expect(rep.requests).toBe(30);
    expect(rep.errors).toBe(0);
    expect(new Set(seen.map((s) => s.key)).size).toBe(30);
    expect(new Set(seen.map((s) => s.vu))).toEqual(new Set(['1', '2', '3']));
    for (const vu of ['1', '2', '3']) {
      const its = seen.filter((s) => s.vu === vu).map((s) => Number(s.it));
      expect(its).toEqual(Array.from({ length: its.length }, (_, i) => i + 1));
    }
  });
});
