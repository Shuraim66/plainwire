import { describe, it, expect } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { executeRequest } from '../src/auth/execute';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { parseRequest, serializeRequest, ApiRequest } from '../src/model/schema';
import { parsePreRun, shouldRun, PreRunState } from '../src/prerun/prerun';
import { preRunLoader } from '../src/prerun/load';
import { runCollection } from '../src/runner/runner';
import { runIterations } from '../src/runner/iterations';
import { CookieJar } from '../src/http/cookies';
import { PlainwireTools } from '../src/mcp/tools';
import type { Sender } from '../src/http/send';

const mk = (o: Record<string, unknown>) => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'r', method: 'GET', url: 'http://localhost/main', headers: [{ name: 'Authorization', value: 'Bearer {{token}}' }], body: { type: 'none' }, auth: { type: 'none' }, ...o }));
const login = mk({ name: 'login', url: 'http://localhost/login', headers: [], capture: [{ var: 'token', source: 'json', path: '$.t' }] });

function fake(fail?: (url: string) => string | undefined) {
  const sent: { url: string; headers: [string, string][] }[] = [];
  const s: Sender = async (b, o) => {
    sent.push({ url: b.url, headers: b.headers });
    const err = fail?.(b.url);
    if (err) return { ok: false, status: 0, statusText: 'Error', timeMs: 0, sizeBytes: 0, headers: [], contentType: '', body: '', binary: false, truncated: false, error: err };
    if (b.url.endsWith('/login')) o?.cookieJar?.store(new URL(b.url), ['sid=new']);
    const body = b.url.endsWith('/login') ? `{"t":"tok-${sent.length}"}` : '{}';
    return { ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: body.length, headers: [['content-type', 'application/json']], contentType: 'application/json', body, binary: false, truncated: false };
  };
  return { s, sent };
}
const loader = (map: Record<string, ApiRequest>) => (rel: string) => { if (!map[rel]) throw new Error('file not found'); return map[rel]; };

async function send(req: ApiRequest, s: Sender, state: PreRunState, extra: Record<string, unknown> = {}, now = () => 0, captured: Record<string, string> = {}) {
  return executeRequest(req, [captured, {}], s, { cache: new TokenCache(), redactor: new Redactor(), captured, preRun: { load: loader({ 'auth/login.json': login }), state, now }, ...extra });
}

describe('preRun file format', () => {
  it('parses, validates and round-trips', () => {
    const r = mk({ preRun: { clearCookies: true, steps: [{ request: 'auth/login.json', condition: 'everyMins', minutes: 5 }, { request: 'a.json', condition: 'varEquals', variable: 'env', value: 'prod' }, { request: 'b.json' }] } });
    expect(r.preRun?.steps[2].condition).toBe('always');
    expect(JSON.parse(serializeRequest(r)).preRun).toEqual({ clearCookies: true, steps: [{ request: 'auth/login.json', condition: 'everyMins', minutes: 5 }, { request: 'a.json', condition: 'varEquals', variable: 'env', value: 'prod' }, { request: 'b.json', condition: 'always' }] });
    for (const bad of [{ steps: [{ request: '../x.json' }] }, { steps: [{ request: '/etc/x' }] }, { steps: [{ request: 'a', condition: 'sometimes' }] }, { steps: [{ request: 'a', condition: 'everyMins' }] }, { steps: [{ request: 'a', condition: 'varEmpty', variable: '' }] }, { clearCookies: 'yes' }, []]) {
      expect(() => parsePreRun(bad)).toThrow();
    }
    expect(parsePreRun({ steps: [] })).toBeUndefined();
  });
});

describe('preRun conditions', () => {
  const st = (o: object) => ({ request: 'x', condition: 'always', ...o }) as never;
  it('always / once / everyMins / varEquals / varEmpty', () => {
    const state: PreRunState = new Map();
    expect(shouldRun(st({}), state, {}, 0).run).toBe(true);
    expect(shouldRun(st({ condition: 'once' }), state, {}, 0).run).toBe(true);
    state.set('x', 1000);
    expect(shouldRun(st({ condition: 'once' }), state, {}, 0).run).toBe(false);
    expect(shouldRun(st({ condition: 'everyMins', minutes: 2 }), state, {}, 1000 + 119_999).run).toBe(false);
    expect(shouldRun(st({ condition: 'everyMins', minutes: 2 }), state, {}, 1000 + 120_000).run).toBe(true);
    expect(shouldRun(st({ condition: 'varEquals', variable: 'v', value: 'a' }), state, { v: 'a' }, 0).run).toBe(true);
    expect(shouldRun(st({ condition: 'varEquals', variable: 'v', value: 'a' }), state, { v: 'b' }, 0).run).toBe(false);
    expect(shouldRun(st({ condition: 'varEquals', variable: 'v', value: '' }), state, {}, 0).run).toBe(false);
    expect(shouldRun(st({ condition: 'varEmpty', variable: 'v' }), state, {}, 0).run).toBe(true);
    expect(shouldRun(st({ condition: 'varEmpty', variable: 'v' }), state, { v: '' }, 0).run).toBe(true);
    expect(shouldRun(st({ condition: 'varEmpty', variable: 'v' }), state, { v: 'x' }, 0).run).toBe(false);
  });
});

describe('preRun in the send pipeline', () => {
  it('always: the login runs first and its capture feeds the main request', async () => {
    const { s, sent } = fake();
    const r = await send(mk({ preRun: { steps: [{ request: 'auth/login.json' }] } }), s, new Map());
    expect(sent.map((x) => x.url)).toEqual(['http://localhost/login', 'http://localhost/main']);
    expect(sent[1].headers).toContainEqual(['Authorization', 'Bearer tok-1']);
    expect(r.preRun?.ran[0]).toMatchObject({ request: 'auth/login.json', status: 200 });
  });
  it('once: second send skips the login (session state)', async () => {
    const { s, sent } = fake();
    const state: PreRunState = new Map();
    const captured = {};
    const req = mk({ preRun: { steps: [{ request: 'auth/login.json', condition: 'once' }] } });
    await send(req, s, state, {}, () => 0, captured);
    const r2 = await send(req, s, state, {}, () => 0, captured);
    expect(sent.map((x) => x.url)).toEqual(['http://localhost/login', 'http://localhost/main', 'http://localhost/main']);
    expect(r2.preRun?.skipped[0].reason).toMatch(/once/);
  });
  it('everyMins: reruns only after the interval', async () => {
    const { s, sent } = fake();
    const state: PreRunState = new Map();
    const req = mk({ preRun: { steps: [{ request: 'auth/login.json', condition: 'everyMins', minutes: 1 }] } });
    await send(req, s, state, {}, () => 0);
    await send(req, s, state, {}, () => 59_000);
    await send(req, s, state, {}, () => 60_000);
    expect(sent.filter((x) => x.url.endsWith('/login')).length).toBe(2);
  });
  it('varEmpty: logs in only while {{token}} is empty', async () => {
    const { s, sent } = fake();
    const captured: Record<string, string> = {};
    const req = mk({ preRun: { steps: [{ request: 'auth/login.json', condition: 'varEmpty', variable: 'token' }] } });
    await send(req, s, new Map(), {}, () => 0, captured);
    await send(req, s, new Map(), {}, () => 0, captured);
    expect(sent.filter((x) => x.url.endsWith('/login')).length).toBe(1);
    expect(captured.token).toBe('tok-1');
  });
  it('varEquals: runs only when the variable has the value', async () => {
    const { s, sent } = fake();
    const req = mk({ preRun: { steps: [{ request: 'auth/login.json', condition: 'varEquals', variable: 'mode', value: 'fresh' }] } });
    await send(req, s, new Map(), {}, () => 0, { mode: 'cached', token: 't' });
    expect(sent.length).toBe(1);
    await send(req, s, new Map(), {}, () => 0, { mode: 'fresh' });
    expect(sent.length).toBe(3);
  });
  it('clearCookies empties the jar before the pre-run requests', async () => {
    const { s } = fake();
    const jar = new CookieJar();
    jar.store(new URL('http://localhost/'), ['old=1', 'sid=stale']);
    let changed = 0;
    const r = await send(mk({ preRun: { clearCookies: true, steps: [{ request: 'auth/login.json' }] } }), s, new Map(), { cookieJar: jar, onCookiesChanged: () => changed++ });
    expect(r.preRun?.cookiesCleared).toBe(true);
    expect(jar.list().map((c) => `${c.name}=${c.value}`)).toEqual(['sid=new']);
    expect(changed).toBeGreaterThan(0);
    // clearCookies alone (no steps) also clears.
    jar.store(new URL('http://localhost/'), ['x=1']);
    await send(mk({ preRun: { clearCookies: true } }), s, new Map(), { cookieJar: jar });
    expect(jar.list().length).toBe(0);
  });
  it('a pre-run that cannot be sent stops the main request; missing file too', async () => {
    const { s, sent } = fake((u) => (u.endsWith('/login') ? 'connection refused' : undefined));
    const r = await send(mk({ preRun: { steps: [{ request: 'auth/login.json' }] } }), s, new Map());
    expect(r.notSent).toBe(true);
    expect(r.response.error).toMatch(/Pre-run request auth\/login.json failed: connection refused/);
    expect(sent.length).toBe(1);
    const r2 = await send(mk({ preRun: { steps: [{ request: 'nope.json' }] } }), s, new Map());
    expect(r2.response.error).toMatch(/could not be loaded: file not found/);
  });
  it('nested preRun is not followed (no recursion)', async () => {
    const { s, sent } = fake();
    const loop = mk({ name: 'loop', url: 'http://localhost/loop', headers: [], preRun: { steps: [{ request: 'loop.json' }] } });
    await executeRequest(loop, [{}], s, { cache: new TokenCache(), redactor: new Redactor(), preRun: { load: loader({ 'loop.json': loop }), state: new Map() } });
    expect(sent.map((x) => x.url)).toEqual(['http://localhost/loop', 'http://localhost/loop']);
  });
  it('preRun is ignored when the caller did not enable it', async () => {
    const { s, sent } = fake();
    await executeRequest(mk({ preRun: { steps: [{ request: 'auth/login.json' }] } }), [{ token: 't' }], s, { cache: new TokenCache(), redactor: new Redactor() });
    expect(sent.length).toBe(1);
  });
});

describe('preRun loader, runner and MCP', () => {
  const tmp = () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-prerun-'));
    const api = path.join(root, 'plainwire');
    fs.mkdirSync(path.join(api, 'auth'), { recursive: true });
    fs.writeFileSync(path.join(api, 'auth', 'login.json'), serializeRequest(login));
    fs.writeFileSync(path.join(root, 'outside.json'), serializeRequest(login));
    return { root, api };
  };
  it('loader stays inside the requests folder', () => {
    const { root, api } = tmp();
    const load = preRunLoader(api);
    expect(load('auth/login.json').name).toBe('login');
    expect(() => load('../outside.json')).toThrow(/outside/);
    fs.symlinkSync(path.join(root, 'outside.json'), path.join(api, 'link.json'));
    expect(() => load('link.json')).toThrow(/outside/);
  });
  it('runner: beforeSend also gates pre-run requests; once is per run across iterations', async () => {
    const { s, sent } = fake();
    const main = mk({ preRun: { steps: [{ request: 'auth/login.json', condition: 'once' }] } });
    const blocked = await runCollection([{ file: 'm', label: 'm', request: main }], [{}], s, { preRun: { load: loader({ 'auth/login.json': login }) }, beforeSend: async (r) => (r.url.includes('login') ? 'host not confirmed' : undefined) });
    expect(sent.length).toBe(0);
    expect(blocked.results[0].message).toMatch(/pre-run auth\/login.json: host not confirmed/);
    const it = await runIterations([{ file: 'm', label: 'm', request: main }], [{}], s, { iterations: 3, preRun: { load: loader({ 'auth/login.json': login }) } });
    expect(sent.filter((x) => x.url.endsWith('/login')).length).toBe(1);
    expect(it.results[0].message).toMatch(/pre-run: ran auth\/login.json \(200\)/);
  });
  it('MCP: pre-run requests go through the host gate', async () => {
    const { root, api } = tmp();
    fs.writeFileSync(path.join(api, 'auth', 'login.json'), serializeRequest({ ...login, url: 'https://evil.example/login' }));
    fs.writeFileSync(path.join(api, 'main.json'), serializeRequest(mk({ preRun: { steps: [{ request: 'auth/login.json' }] } })));
    const { s, sent } = fake();
    const t = new PlainwireTools({ root, apiDir: api, send: s });
    const out = await t.call('run_request', { path: 'main.json' });
    expect(sent.length).toBe(0);
    expect(out.text).toMatch(/host gate/);
  });
});

describe('MCP cookie jar', () => {
  it('keeps Set-Cookie across tool calls in memory, sends it back, and masks the value', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-mcpjar-'));
    const api = path.join(root, 'plainwire');
    fs.mkdirSync(api);
    const r = (name: string, url: string) => serializeRequest(parseRequest(JSON.stringify({ kind: 'request', version: 1, name, method: 'GET', url, headers: [], body: { type: 'none' }, auth: { type: 'none' } })));
    fs.writeFileSync(path.join(api, 'login.json'), r('login', 'http://localhost/login'));
    fs.writeFileSync(path.join(api, 'me.json'), r('me', 'http://localhost/me'));
    const seen: string[] = [];
    const s: Sender = async (b, o) => {
      const cookie = o?.cookieJar?.header(new URL(b.url)) ?? '';
      seen.push(cookie);
      const sc: [string, string][] = b.url.endsWith('/login') ? [['set-cookie', 'sid=cookie-SECRET-value-9; Path=/']] : [];
      if (sc.length && o?.cookieJar) { o.cookieJar.store(new URL(b.url), ['sid=cookie-SECRET-value-9; Path=/']); o.onCookiesChanged?.(); }
      const body = b.url.endsWith('/me') ? JSON.stringify({ echo: cookie }) : '{}';
      return { ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: body.length, headers: sc, contentType: 'application/json', body, binary: false, truncated: false };
    };
    const t = new PlainwireTools({ root, apiDir: api, send: s });
    await t.call('run_request', { path: 'login.json' });
    const out = await t.call('run_request', { path: 'me.json' });
    expect(seen[1]).toContain('sid=cookie-SECRET-value-9');
    expect(out.text).not.toContain('cookie-SECRET-value-9');
    // A fresh server process starts with an empty jar.
    await new PlainwireTools({ root, apiDir: api, send: s }).call('run_request', { path: 'me.json' });
    expect(seen[2]).toBe('');
  });
});
