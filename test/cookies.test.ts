import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { CookieJar, defaultPath, maskSetCookie, mergeCookieHeader, parseSetCookie, pathMatch } from '../src/http/cookies';
import { sendRequest } from '../src/http/send';
import { executeRequest } from '../src/auth/execute';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import type { ApiRequest } from '../src/model/schema';

const T0 = Date.UTC(2026, 0, 1);
const u = (s: string) => new URL(s);

describe('parseSetCookie', () => {
  it('parses name, value and attributes', () => {
    const c = parseSetCookie('sid=abc123; Path=/api; Secure; HttpOnly; SameSite=Lax; Max-Age=60', u('https://a.test/login'), T0)!;
    expect(c).toMatchObject({ name: 'sid', value: 'abc123', domain: 'a.test', hostOnly: true, path: '/api', secure: true, httpOnly: true, sameSite: 'Lax', expires: T0 + 60000 });
  });
  it('default path is the directory of the request path', () => {
    expect(defaultPath(u('https://a.test/a/b/c'))).toBe('/a/b');
    expect(defaultPath(u('https://a.test/a'))).toBe('/');
    expect(parseSetCookie('x=1', u('https://a.test/a/b'), T0)!.path).toBe('/a');
  });
  it('Max-Age beats Expires', () => {
    const c = parseSetCookie('x=1; Expires=Wed, 01 Jan 2099 00:00:00 GMT; Max-Age=10', u('https://a.test/'), T0)!;
    expect(c.expires).toBe(T0 + 10000);
    expect(parseSetCookie('x=1; Expires=Wed, 01 Jan 2099 00:00:00 GMT', u('https://a.test/'), T0)!.expires).toBe(Date.UTC(2099, 0, 1));
  });
  it('Domain attribute: leading dot stripped, must domain-match, no bare TLD, not for IPs', () => {
    expect(parseSetCookie('x=1; Domain=.example.com', u('https://api.example.com/'), T0)).toMatchObject({ domain: 'example.com', hostOnly: false });
    expect(parseSetCookie('x=1; Domain=other.com', u('https://api.example.com/'), T0)).toBeUndefined();
    expect(parseSetCookie('x=1; Domain=com', u('https://api.example.com/'), T0)).toBeUndefined();
    expect(parseSetCookie('x=1; Domain=0.0.1', u('http://127.0.0.1/'), T0)).toBeUndefined();
    expect(parseSetCookie('x=1; Domain=localhost', u('http://localhost/'), T0)).toMatchObject({ domain: 'localhost', hostOnly: true });
  });
  it('rejects Secure cookies from http and enforces __Secure-/__Host- prefixes', () => {
    expect(parseSetCookie('x=1; Secure', u('http://a.test/'), T0)).toBeUndefined();
    expect(parseSetCookie('__Secure-x=1', u('https://a.test/'), T0)).toBeUndefined();
    expect(parseSetCookie('__Secure-x=1; Secure', u('https://a.test/'), T0)).toBeDefined();
    expect(parseSetCookie('__Host-x=1; Secure; Path=/a', u('https://a.test/'), T0)).toBeUndefined();
    expect(parseSetCookie('__Host-x=1; Secure; Path=/', u('https://a.test/'), T0)).toBeDefined();
    expect(parseSetCookie('__Host-x=1; Secure; Path=/; Domain=a.test', u('https://sub.a.test/'), T0)).toBeUndefined();
  });
  it('rejects junk', () => {
    expect(parseSetCookie('novalue', u('https://a.test/'), T0)).toBeUndefined();
    expect(parseSetCookie('=1', u('https://a.test/'), T0)).toBeUndefined();
    expect(parseSetCookie('a=' + 'x'.repeat(5000), u('https://a.test/'), T0)).toBeUndefined();
  });
});

describe('CookieJar matching', () => {
  it('host-only cookies do not go to subdomains; domain cookies do', () => {
    const j = new CookieJar();
    j.store(u('https://example.com/'), ['host=1', 'dom=2; Domain=example.com'], T0);
    expect(j.header(u('https://example.com/'), T0)).toBe('host=1; dom=2');
    expect(j.header(u('https://api.example.com/'), T0)).toBe('dom=2');
    expect(j.header(u('https://notexample.com/'), T0)).toBeUndefined();
    expect(j.header(u('https://example.com.evil.test/'), T0)).toBeUndefined();
  });
  it('path matching and longest path first', () => {
    expect(pathMatch('/api/v1', '/api')).toBe(true);
    expect(pathMatch('/apix', '/api')).toBe(false);
    expect(pathMatch('/api/', '/api/')).toBe(true);
    const j = new CookieJar();
    j.store(u('https://a.test/'), ['a=root; Path=/', 'b=api; Path=/api'], T0);
    expect(j.header(u('https://a.test/api/users'), T0)).toBe('b=api; a=root');
    expect(j.header(u('https://a.test/other'), T0)).toBe('a=root');
  });
  it('Secure cookies only over https', () => {
    const j = new CookieJar();
    j.store(u('https://a.test/'), ['s=1; Secure', 'p=2'], T0);
    expect(j.header(u('https://a.test/'), T0)).toBe('s=1; p=2');
    expect(j.header(u('http://a.test/'), T0)).toBe('p=2');
  });
  it('expired cookies are dropped; Max-Age=0 deletes; same key replaces', () => {
    const j = new CookieJar();
    j.store(u('https://a.test/'), ['a=1; Max-Age=10', 'b=1'], T0);
    expect(j.header(u('https://a.test/'), T0 + 5000)).toBe('a=1; b=1');
    expect(j.header(u('https://a.test/'), T0 + 11000)).toBe('b=1');
    expect(j.size).toBe(1);
    j.store(u('https://a.test/'), ['b=2'], T0);
    expect(j.header(u('https://a.test/'), T0)).toBe('b=2');
    j.store(u('https://a.test/'), ['b=x; Max-Age=0'], T0);
    expect(j.size).toBe(0);
  });
  it('round-trips through JSON (persistence)', () => {
    const j = new CookieJar();
    j.store(u('https://a.test/'), ['a=1; HttpOnly'], T0);
    const j2 = new CookieJar(JSON.parse(JSON.stringify(j)));
    expect(j2.header(u('https://a.test/'), T0)).toBe('a=1');
    expect(j2.list(T0)[0].httpOnly).toBe(true);
  });
});

describe('manual Cookie header precedence', () => {
  it('adds a Cookie header when there is none', () => {
    expect(mergeCookieHeader([['Accept', '*/*']], 'a=1')).toEqual([['Accept', '*/*'], ['Cookie', 'a=1']]);
  });
  it('manual header wins per name, jar fills the rest', () => {
    expect(mergeCookieHeader([['cookie', 'a=manual']], 'a=jar; b=jar')).toEqual([['cookie', 'a=manual; b=jar']]);
  });
  it('manual header untouched when jar adds nothing new', () => {
    const h: [string, string][] = [['Cookie', 'a=manual']];
    expect(mergeCookieHeader(h, 'a=jar')).toBe(h);
    expect(mergeCookieHeader(h, undefined)).toBe(h);
  });
});

describe('masking', () => {
  it('masks the value but keeps attributes', () => {
    expect(maskSetCookie('sid=SECRET; Path=/; HttpOnly')).toBe('sid=•••; Path=/; HttpOnly');
    expect(maskSetCookie('sid=SECRET')).toBe('sid=•••');
  });
});

// ---- live: send loop with real servers ----
const servers: http.Server[] = [];
afterAll(() => servers.forEach((s) => s.close()));
function server(handler: http.RequestListener) {
  const s = http.createServer(handler);
  servers.push(s);
  return new Promise<string>((r) => s.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));
}

describe('send with a cookie jar', () => {
  it('stores Set-Cookie and sends it on the next request', async () => {
    const seen: (string | undefined)[] = [];
    const base = await server((req, res) => {
      seen.push(req.headers.cookie);
      if (req.url === '/login') res.setHeader('Set-Cookie', ['sid=S1; Path=/', 'pref=dark; Path=/']);
      res.end('ok');
    });
    const jar = new CookieJar();
    let changed = 0;
    await sendRequest({ method: 'POST', url: base + '/login', headers: [], missingVars: [] } as never, { cookieJar: jar, onCookiesChanged: () => changed++ });
    await sendRequest({ method: 'GET', url: base + '/me', headers: [['Cookie', 'pref=light']], missingVars: [] } as never, { cookieJar: jar });
    expect(changed).toBe(1);
    expect(seen[0]).toBeUndefined();
    expect(seen[1]).toBe('pref=light; sid=S1');
  });

  it('cookie set on a redirect response is kept, and never leaks cross-domain', async () => {
    const evilSeen: (string | undefined)[] = [];
    const evil = (await server((req, res) => { evilSeen.push(req.headers.cookie); res.end('evil'); })).replace('127.0.0.1', 'localhost');
    const originSeen: (string | undefined)[] = [];
    const origin = await server((req, res) => {
      originSeen.push(req.headers.cookie);
      if (req.url === '/go') { res.writeHead(302, { location: evil + '/x', 'set-cookie': 'sid=FROM_REDIRECT; Path=/' }); res.end(); return; }
      res.end('ok');
    });
    const jar = new CookieJar();
    jar.store(new URL(origin), ['old=1; Path=/']);
    const r = await sendRequest({ method: 'GET', url: origin + '/go', headers: [['Cookie', 'manual=1']], missingVars: [] } as never, { cookieJar: jar });
    expect(r.body).toBe('evil');
    expect(originSeen[0]).toBe('manual=1; old=1');
    expect(evilSeen[0]).toBeUndefined(); // neither manual nor jar cookies follow to another host
    expect(jar.header(new URL(origin))).toBe('old=1; sid=FROM_REDIRECT');
  });

  it('executeRequest masks Set-Cookie values in the returned response', async () => {
    const base = await server((_req, res) => { res.setHeader('Set-Cookie', 'sid=TOPSECRET; HttpOnly'); res.end('{}'); });
    const req = { name: 'x', method: 'GET', url: base, params: [], headers: [], body: { type: 'none' }, auth: { type: 'none' } } as unknown as ApiRequest;
    const jar = new CookieJar();
    const x = await executeRequest(req, [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), cookieJar: jar });
    expect(JSON.stringify(x)).not.toContain('TOPSECRET');
    expect(x.response.headers.find(([k]) => k === 'set-cookie')?.[1]).toBe('sid=•••; HttpOnly');
    expect(jar.header(new URL(base))).toBe('sid=TOPSECRET');
  });
});
