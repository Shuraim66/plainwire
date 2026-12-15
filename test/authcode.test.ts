import * as http from 'node:http';
import { createHash } from 'node:crypto';
import { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { executeRequest, RefreshTokenStore } from '../src/auth/execute';
import { buildAuthorizeUrl, buildTokenRequest, pkceChallenge, pkcePair, TokenCache } from '../src/auth/oauth2';
import { sendRequest } from '../src/http/send';
import { ApiRequest, newRequest, OAuth2Auth, parseRequest, serializeRequest } from '../src/model/schema';
import { Redactor } from '../src/security/redact';
import { collectUntrusted } from '../src/security/hostTrust';

const b64url = (b: Buffer) => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** Fake authorization server + protected API on one local port. */
let srv: http.Server;
let base = '';
const codes = new Map<string, { challenge?: string; redirect: string; clientId: string }>();
let tokenBodies: URLSearchParams[] = [];
let tokenAuthHeaders: (string | undefined)[] = [];
let authorizeQueries: URLSearchParams[] = [];
let issued = 0;
let denyNext = false;

beforeAll(async () => {
  srv = http.createServer((q, s) => {
    const u = new URL(q.url ?? '/', 'http://x');
    if (u.pathname === '/authorize') {
      authorizeQueries.push(u.searchParams);
      const redirect = u.searchParams.get('redirect_uri')!;
      const state = u.searchParams.get('state')!;
      const to = new URL(redirect);
      if (denyNext) {
        denyNext = false;
        to.searchParams.set('error', 'access_denied');
      } else {
        const code = `code-${codes.size + 1}`;
        codes.set(code, { challenge: u.searchParams.get('code_challenge') ?? undefined, redirect, clientId: u.searchParams.get('client_id')! });
        to.searchParams.set('code', code);
      }
      to.searchParams.set('state', state);
      s.writeHead(302, { Location: to.toString() });
      s.end();
      return;
    }
    if (u.pathname === '/token') {
      let body = '';
      q.on('data', (c) => (body += c));
      q.on('end', () => {
        const p = new URLSearchParams(body);
        tokenBodies.push(p);
        tokenAuthHeaders.push(q.headers.authorization);
        s.setHeader('Content-Type', 'application/json');
        if (p.get('grant_type') === 'authorization_code') {
          const c = codes.get(p.get('code') ?? '');
          const v = p.get('code_verifier');
          if (!c || c.redirect !== p.get('redirect_uri') || (c.challenge && (!v || b64url(createHash('sha256').update(v).digest()) !== c.challenge))) {
            s.statusCode = 400;
            s.end(JSON.stringify({ error: 'invalid_grant' }));
            return;
          }
          codes.delete(p.get('code')!);
        } else if (p.get('grant_type') === 'refresh_token') {
          if (p.get('refresh_token') !== 'REFRESH-1') {
            s.statusCode = 400;
            s.end(JSON.stringify({ error: 'invalid_grant' }));
            return;
          }
        }
        issued++;
        s.end(JSON.stringify({ access_token: `ACCESS-${issued}`, expires_in: 3600, refresh_token: 'REFRESH-1' }));
      });
      return;
    }
    if (u.pathname === '/api') {
      s.setHeader('Content-Type', 'application/json');
      s.end(JSON.stringify({ auth: q.headers.authorization ?? null }));
      return;
    }
    s.statusCode = 404;
    s.end();
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => srv.close());

/** A "browser": GET the authorize URL, follow one redirect to the loopback callback, keep the page text. */
const pages: string[] = [];
async function browser(url: string): Promise<boolean> {
  void (async () => {
    const r1 = await fetch(url, { redirect: 'manual' });
    const loc = r1.headers.get('location');
    if (!loc) return;
    const r2 = await fetch(loc);
    pages.push(await r2.text());
  })();
  return true;
}

function memStore(): RefreshTokenStore & { m: Map<string, string> } {
  const m = new Map<string, string>();
  return { m, get: async (k) => m.get(k), set: async (k, v) => void m.set(k, v), delete: async (k) => void m.delete(k) };
}

function codeRequest(extra: Partial<OAuth2Auth> = {}): ApiRequest {
  const r = newRequest('me', 'GET', `${base}/api`);
  r.auth = { type: 'oauth2', grant: 'authorization_code', authUrl: `${base}/authorize`, tokenUrl: `${base}/token`, clientId: 'cid', clientSecret: 'SECRET-CLIENT', clientAuth: 'basic', scope: 'read', ...extra };
  return r;
}

describe('authorization code + PKCE', () => {
  it('schema: round-trip, key order, defaults, validation', () => {
    const r = codeRequest({ redirectUri: 'http://127.0.0.1:8765/callback', pkce: false });
    const text = serializeRequest(r);
    expect(text.indexOf('"grant": "authorization_code"')).toBeLessThan(text.indexOf('"authUrl"'));
    expect(text.indexOf('"authUrl"')).toBeLessThan(text.indexOf('"tokenUrl"'));
    expect(parseRequest(text).auth).toEqual(r.auth);
    const d = parseRequest(serializeRequest(codeRequest()));
    expect(d.auth).not.toHaveProperty('pkce');
    expect(d.auth).not.toHaveProperty('redirectUri');
    const bad = (auth: object) => () => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'x', method: 'GET', url: 'u', auth: { type: 'oauth2', grant: 'authorization_code', tokenUrl: 't', clientId: 'c', ...auth } }));
    expect(bad({ redirectUri: 'https://evil.test/cb' })).toThrow('"auth.redirectUri" must be a loopback URL like http://127.0.0.1:8765/callback');
    expect(bad({ redirectUri: 'http://127.0.0.1/cb' })).toThrow(/loopback/);
    expect(bad({ pkce: 'yes' })).toThrow('"auth.pkce" must be true or false');
    expect(bad({ grant: 'password' })).toThrow('unsupported oauth2 grant "password"');
  });

  it('PKCE: 43-char verifier, S256 challenge (RFC 7636 appendix B vector)', () => {
    const p = pkcePair();
    expect(p.verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
    const t = buildTokenRequest(codeRequest().auth as OAuth2Auth, []);
    const u = new URL(buildAuthorizeUrl(t, 'http://127.0.0.1:1/cb', 'S', 'C'));
    expect(Object.fromEntries(u.searchParams)).toEqual({ response_type: 'code', client_id: 'cid', redirect_uri: 'http://127.0.0.1:1/cb', scope: 'read', state: 'S', code_challenge: 'C', code_challenge_method: 'S256' });
  });

  it('full flow: browser sign-in, code exchange with verifier, token used and masked, refresh token stored, cache reused', async () => {
    tokenBodies = [];
    tokenAuthHeaders = [];
    authorizeQueries = [];
    pages.length = 0;
    const cache = new TokenCache();
    const red = new Redactor();
    const store = memStore();
    let opened = 0;
    const authCode = { openBrowser: async (u: string) => (opened++, browser(u)), refreshTokens: store, waitMs: 5000 };
    const x = await executeRequest(codeRequest(), [], sendRequest, { cache, redactor: red, authCode });
    expect(x.response.status).toBe(200);
    expect(opened).toBe(1);
    const q = authorizeQueries[0];
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/);
    expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokenBodies[0].get('grant_type')).toBe('authorization_code');
    expect(tokenBodies[0].get('code_verifier')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(tokenBodies[0].has('client_secret')).toBe(false);
    expect(tokenAuthHeaders[0]).toMatch(/^Basic /);
    // the API saw the token; everything returned is masked
    expect(JSON.stringify(x)).not.toMatch(/ACCESS-\d|REFRESH-1|SECRET-CLIENT|code-\d/);
    expect(store.m.size).toBe(1);
    expect([...store.m.values()]).toEqual(['REFRESH-1']);
    expect(pages[0]).toContain('Signed in');
    // second send: cached access token, no browser, no token request
    const y = await executeRequest(codeRequest(), [], sendRequest, { cache, redactor: red, authCode });
    expect(y.response.status).toBe(200);
    expect(opened).toBe(1);
    expect(tokenBodies).toHaveLength(1);
    // new session (empty cache): refresh token, no browser
    const z = await executeRequest(codeRequest(), [], sendRequest, { cache: new TokenCache(), redactor: red, authCode });
    expect(z.response.status).toBe(200);
    expect(opened).toBe(1);
    expect(tokenBodies[1].get('grant_type')).toBe('refresh_token');
  });

  it('public client without secret and PKCE off: client_id in body, no Basic, no challenge', async () => {
    tokenBodies = [];
    tokenAuthHeaders = [];
    authorizeQueries = [];
    const x = await executeRequest(codeRequest({ clientSecret: '', pkce: false }), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), authCode: { openBrowser: browser, waitMs: 5000 } });
    expect(x.response.status).toBe(200);
    expect(authorizeQueries[0].has('code_challenge')).toBe(false);
    expect(tokenBodies[0].get('client_id')).toBe('cid');
    expect(tokenBodies[0].has('code_verifier')).toBe(false);
    expect(tokenAuthHeaders[0]).toBeUndefined();
  });

  it('fixed redirect URI is honoured', async () => {
    authorizeQueries = [];
    const port = 20000 + Math.floor(Math.random() * 20000);
    const x = await executeRequest(codeRequest({ redirectUri: `http://127.0.0.1:${port}/cb/here` }), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), authCode: { openBrowser: browser, waitMs: 5000 } });
    expect(x.response.status).toBe(200);
    expect(authorizeQueries[0].get('redirect_uri')).toBe(`http://127.0.0.1:${port}/cb/here`);
  });

  it('denied sign-in, forged state, timeout and no browser support all fail without calling the API', async () => {
    denyNext = true;
    const d = await executeRequest(codeRequest(), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), authCode: { openBrowser: browser, waitMs: 5000 } });
    expect(d.notSent).toBe(true);
    expect(d.response.error).toBe('oauth2 authorization failed (access_denied)');

    // forged callback with a wrong state is ignored; nothing arrives -> timeout
    const forged = async (url: string) => {
      const redirect = new URL(url).searchParams.get('redirect_uri')!;
      const page = await (await fetch(`${redirect}?code=evil&state=wrong<script>`)).text();
      pages.push(page);
      return true;
    };
    pages.length = 0;
    const f = await executeRequest(codeRequest(), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), authCode: { openBrowser: forged, waitMs: 300 } });
    expect(f.response.error).toBe('oauth2 sign-in timed out (no browser callback)');
    expect(pages[0]).not.toContain('script');
    expect(pages[0]).not.toContain('evil');

    const n = await executeRequest(codeRequest(), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor() });
    expect(n.notSent).toBe(true);
    expect(n.response.error).toMatch(/needs a browser sign-in.*nothing was sent/);

    const c = await executeRequest(codeRequest(), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), authCode: { openBrowser: async () => false } });
    expect(c.response.error).toBe('oauth2 sign-in cancelled (browser not opened)');

    const h = await executeRequest(codeRequest({ authUrl: 'http://evil.test/authorize' }), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), authCode: { openBrowser: browser } });
    expect(h.response.error).toBe('oauth2 authorization URL must use https (http only for localhost)');
  });

  it('an invalid stored refresh token is dropped and the browser flow runs', async () => {
    const store = memStore();
    const t = buildTokenRequest(codeRequest().auth as OAuth2Auth, []);
    const { tokenCacheKey } = await import('../src/auth/oauth2');
    store.m.set(tokenCacheKey(t), 'REVOKED');
    let opened = 0;
    const x = await executeRequest(codeRequest(), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), authCode: { openBrowser: async (u) => (opened++, browser(u)), refreshTokens: store, waitMs: 5000 } });
    expect(x.response.status).toBe(200);
    expect(opened).toBe(1);
    expect([...store.m.values()]).toEqual(['REFRESH-1']);
  });

  it('host gate lists the sign-in origin and the token origin', () => {
    const r = codeRequest();
    r.auth = { ...(r.auth as OAuth2Auth), authUrl: 'https://login.example.test/authorize', tokenUrl: 'https://token.example.test/token' };
    const u = collectUntrusted([{ name: 'me', request: r }], [], []);
    expect(u.map((x) => [x.origin, x.requestNames])).toEqual([
      ['https://login.example.test', ['me (OAuth2 sign-in)']],
      ['https://token.example.test', ['me (OAuth2 token)']],
    ]); // the API itself is on 127.0.0.1, a built-in trusted host
  });
});
