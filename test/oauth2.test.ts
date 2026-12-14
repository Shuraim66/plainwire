import * as fs from 'node:fs';
import * as http from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { executeRequest } from '../src/auth/execute';
import { buildTokenRequest, parseTokenResponse, TokenCache, tokenCacheKey } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { sendRequest, Sender } from '../src/http/send';
import { ApiRequest, newRequest, OAuth2Auth, serializeRequest } from '../src/model/schema';
import { writeRequest } from '../src/model/store';
import { runCollection } from '../src/runner/runner';
import { runnerBody } from '../src/ui/runnerView';
import { collectUntrusted } from '../src/security/hostTrust';

const SECRET = 'cs-SUPER-secret-9f3a';
const CLIENT_ID = 'client-abc';

interface Hits { token: number; api: number; tokenBodies: string[]; tokenAuth: (string | undefined)[]; apiAuth: (string | undefined)[]; redirectTarget: number }
let hits: Hits;
let tokenSeq = 0;
/** Behaviour knobs per test. */
let mode: { token: 'ok' | 'redirect' | 'error' | 'noexp'; api: 'echo' | '401-once' | '401-always'; expiresIn?: number };
let base = '';
let server: http.Server;

const currentToken = () => `at-TOKEN-${tokenSeq}-zz`;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      if (req.url === '/token') {
        hits.token++;
        hits.tokenBodies.push(body);
        hits.tokenAuth.push(req.headers.authorization);
        if (mode.token === 'redirect') {
          res.writeHead(302, { location: `${base}/elsewhere` });
          res.end();
          return;
        }
        if (mode.token === 'error') {
          res.writeHead(401, { 'content-type': 'application/json' });
          // A hostile/buggy server echoes the secret back: it must not reach the message.
          res.end(JSON.stringify({ error: 'invalid_client', error_description: `bad secret ${SECRET}` }));
          return;
        }
        tokenSeq++;
        res.writeHead(200, { 'content-type': 'application/json' });
        const o: Record<string, unknown> = { access_token: currentToken(), token_type: 'Bearer' };
        if (mode.token !== 'noexp') o.expires_in = mode.expiresIn ?? 3600;
        res.end(JSON.stringify(o));
        return;
      }
      if (req.url === '/elsewhere') {
        hits.redirectTarget++;
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ access_token: 'stolen-token-xyz' }));
        return;
      }
      hits.api++;
      hits.apiAuth.push(req.headers.authorization);
      if (mode.api === '401-always' || (mode.api === '401-once' && hits.api === 1)) {
        res.writeHead(401);
        res.end('expired');
        return;
      }
      // Echo the credentials back in a header and the body (worst case for leaks).
      res.writeHead(200, { 'content-type': 'application/json', 'x-echo-auth': req.headers.authorization ?? '' });
      res.end(JSON.stringify({ ok: true, auth: req.headers.authorization, token: (req.headers.authorization ?? '').replace('Bearer ', '') }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

beforeEach(() => {
  hits = { token: 0, api: 0, tokenBodies: [], tokenAuth: [], apiAuth: [], redirectTarget: 0 };
  mode = { token: 'ok', api: 'echo' };
});

function oauthReq(over: Partial<OAuth2Auth> = {}): ApiRequest {
  const r = newRequest('o', 'GET', `${base}/api`);
  r.headers = [{ name: 'Authorization', value: 'Bearer user-supplied' }];
  r.auth = { type: 'oauth2', grant: 'client_credentials', tokenUrl: '{{TOKEN_URL}}', clientId: '{{CID}}', clientSecret: '{{CSECRET}}', scope: 'read', clientAuth: 'basic', ...over };
  return r;
}
const maps = () => [{ TOKEN_URL: `${base}/token`, CID: CLIENT_ID, CSECRET: SECRET }];
const fresh = () => ({ cache: new TokenCache(), redactor: new Redactor() });

describe('oauth2 client_credentials send path', () => {
  it('fetches a token, replaces the Authorization header, and caches it for the session', async () => {
    const o = fresh();
    const r1 = await executeRequest(oauthReq(), maps(), sendRequest, o);
    const r2 = await executeRequest(oauthReq(), maps(), sendRequest, o);
    expect(r1.response.status).toBe(200);
    expect(r2.response.status).toBe(200);
    expect(hits.token).toBe(1);
    expect(hits.api).toBe(2);
    expect(hits.apiAuth).toEqual([`Bearer ${currentToken()}`, `Bearer ${currentToken()}`]);
    expect(hits.tokenAuth[0]).toBe(`Basic ${Buffer.from(`${CLIENT_ID}:${SECRET}`).toString('base64')}`);
    expect(hits.tokenBodies[0]).toBe('grant_type=client_credentials&scope=read');
    expect(o.cache.size).toBe(1);
  });

  it('sends client credentials in the body when clientAuth is body', async () => {
    await executeRequest(oauthReq({ clientAuth: 'body' }), maps(), sendRequest, fresh());
    expect(hits.tokenAuth[0]).toBeUndefined();
    expect(hits.tokenBodies[0]).toBe(`grant_type=client_credentials&client_id=${CLIENT_ID}&client_secret=${SECRET}&scope=read`);
  });

  it('different settings (scope) use a different cache entry', async () => {
    const o = fresh();
    await executeRequest(oauthReq(), maps(), sendRequest, o);
    await executeRequest(oauthReq({ scope: 'write' }), maps(), sendRequest, o);
    expect(hits.token).toBe(2);
    const k1 = tokenCacheKey(buildTokenRequest(oauthReq().auth as OAuth2Auth, maps()));
    const k2 = tokenCacheKey(buildTokenRequest(oauthReq({ scope: 'write' }).auth as OAuth2Auth, maps()));
    expect(k1).not.toBe(k2);
    expect(k1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refreshes after expiry (expires_in minus 30 s skew)', async () => {
    let now = 1_000_000;
    const o = { cache: new TokenCache(() => now), redactor: new Redactor() };
    mode.expiresIn = 60;
    await executeRequest(oauthReq(), maps(), sendRequest, o);
    now += 29_000;
    await executeRequest(oauthReq(), maps(), sendRequest, o);
    expect(hits.token).toBe(1);
    now += 2_000; // 31 s > 60 - 30
    await executeRequest(oauthReq(), maps(), sendRequest, o);
    expect(hits.token).toBe(2);
  });

  it('a token without expires_in stays valid until a 401', async () => {
    let now = 0;
    const o = { cache: new TokenCache(() => now), redactor: new Redactor() };
    mode.token = 'noexp';
    await executeRequest(oauthReq(), maps(), sendRequest, o);
    now += 365 * 24 * 3600 * 1000;
    await executeRequest(oauthReq(), maps(), sendRequest, o);
    expect(hits.token).toBe(1);
  });

  it('on 401 drops the token, fetches a new one and retries exactly once', async () => {
    mode.api = '401-once';
    const r = await executeRequest(oauthReq(), maps(), sendRequest, fresh());
    expect(r.response.status).toBe(200);
    expect(hits.token).toBe(2);
    expect(hits.api).toBe(2);
    expect(hits.apiAuth[0]).not.toBe(hits.apiAuth[1]);
  });

  it('never retries more than once', async () => {
    mode.api = '401-always';
    const r = await executeRequest(oauthReq(), maps(), sendRequest, fresh());
    expect(r.response.status).toBe(401);
    expect(hits.api).toBe(2);
    expect(hits.token).toBe(2);
  });

  it('does not follow redirects from the token endpoint', async () => {
    mode.token = 'redirect';
    const r = await executeRequest(oauthReq(), maps(), sendRequest, fresh());
    expect(r.notSent).toBe(true);
    expect(r.response.error).toBe('oauth2 token request failed: HTTP 302');
    expect(hits.redirectTarget).toBe(0);
    expect(hits.api).toBe(0);
  });

  it('unresolved variables in the oauth2 settings: nothing is sent', async () => {
    const calls: string[] = [];
    const spy: Sender = async (b, o) => { calls.push(b.url); return sendRequest(b, o); };
    const r = await executeRequest(oauthReq({ clientSecret: '{{NOPE}}' }), maps(), spy, fresh());
    expect(calls).toEqual([]);
    expect(r.notSent).toBe(true);
    expect(r.missingVars).toContain('NOPE');
    expect(r.response.error).toMatch(/unresolved variables: \{\{NOPE\}\}; nothing was sent/);
  });

  it('token errors carry only the status and a safe error code', async () => {
    mode.token = 'error';
    const r = await executeRequest(oauthReq(), maps(), sendRequest, fresh());
    expect(r.response.error).toBe('oauth2 token request failed: HTTP 401 (invalid_client)');
    expect(hits.api).toBe(0);
    expect(parseTokenResponse(400, '{"error":"<script>"}')).toEqual({ ok: false, error: 'oauth2 token request failed: HTTP 400' });
    expect(parseTokenResponse(200, '{"access_token":"t1234","expires_in":"90"}')).toEqual({ ok: true, token: 't1234', expiresIn: 90 });
  });
});

describe('oauth2: tokens and client secrets never leak', () => {
  const leaks = (s: string) => {
    const tokens = Array.from({ length: tokenSeq + 1 }, (_, i) => `at-TOKEN-${i}-zz`);
    return [SECRET, encodeURIComponent(SECRET), ...tokens].filter((t) => s.includes(t));
  };

  it('response view, history entry and error messages are masked', async () => {
    const o = fresh();
    const r = await executeRequest(oauthReq(), maps(), sendRequest, o);
    // What the editor posts to the webview and keeps in history.
    const historyEntry = { at: 'now', method: r.method, url: r.url, env: null, response: r.response, tests: r.expect };
    const shown = JSON.stringify(historyEntry);
    expect(r.response.body).toContain('<masked>');
    expect(r.response.headers.find(([k]) => k === 'x-echo-auth')?.[1]).toBe('Bearer <masked>');
    expect(leaks(shown)).toEqual([]);

    mode.token = 'error';
    const e = await executeRequest(oauthReq({ scope: 'other' }), maps(), sendRequest, o);
    expect(leaks(JSON.stringify(e))).toEqual([]);
  });

  it('a secret in the URL query is masked in the shown URL', async () => {
    const req = oauthReq();
    req.url = `${base}/api?echo={{CSECRET}}`;
    const r = await executeRequest(req, maps(), sendRequest, fresh());
    expect(r.url).toContain('<masked>');
    expect(leaks(r.url)).toEqual([]);
  });

  it('collection runner results, failure messages and the rendered runner view are masked', async () => {
    const reqs = [oauthReq(), oauthReq()];
    reqs[1].expect = { assertions: [{ source: 'json', path: '$.auth', op: 'equals', value: 'nope' }, { source: 'body', op: 'contains', value: 'never-there' }] };
    const s = await runCollection(reqs.map((request, i) => ({ file: `f${i}`, label: `r${i}`, request })), maps(), sendRequest, { tokenCache: new TokenCache(), redactor: new Redactor() });
    expect(s.results[0].passed).toBe(true);
    expect(s.results[1].passed).toBe(false);
    expect(s.results[1].message).toContain('json $.auth equals: expected "nope", received "Bearer <masked>"');
    expect(leaks(JSON.stringify(s))).toEqual([]);
    const html = runnerBody({ title: 't', env: undefined, total: 2, results: s.results, summary: s });
    expect(leaks(html)).toEqual([]);
    expect(hits.token).toBe(1);
  });

  it('nothing is written to disk: the saved request file keeps only {{vars}}', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-oauth-'));
    try {
      const req = oauthReq();
      await executeRequest(req, maps(), sendRequest, fresh());
      const file = path.join(dir, 'o.json');
      writeRequest(file, req);
      const onDisk = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');
      expect(onDisk).toContain('{{CSECRET}}');
      expect(leaks(onDisk)).toEqual([]);
      expect(leaks(serializeRequest(req))).toEqual([]);
      // The request object itself was not mutated with a token.
      expect(req.headers).toEqual([{ name: 'Authorization', value: 'Bearer user-supplied' }]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('nothing is logged to the console', async () => {
    const logged: string[] = [];
    const orig = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    for (const k of Object.keys(orig) as (keyof typeof orig)[]) console[k] = (...a: unknown[]) => void logged.push(a.map(String).join(' '));
    try {
      mode.api = '401-once';
      await executeRequest(oauthReq(), maps(), sendRequest, fresh());
      mode.token = 'error';
      await executeRequest(oauthReq({ scope: 'x' }), maps(), sendRequest, fresh());
    } finally {
      Object.assign(console, orig);
    }
    expect(logged).toEqual([]);
  });
});

describe('oauth2: host confirmation covers the token endpoint', () => {
  it('lists the token origin with the request origin', () => {
    const req = oauthReq();
    req.url = 'https://api.example.com/x';
    const u = collectUntrusted([{ name: 'o', request: req }], [{ TOKEN_URL: 'https://auth.example.com/token', CID: 'c', CSECRET: 's' }], []);
    expect(u.map((x) => x.origin)).toEqual(['https://auth.example.com', 'https://api.example.com']);
    expect(u[0].requestNames).toEqual(['o (OAuth2 token)']);
    expect(u[0].varNames).toEqual(['CID', 'CSECRET', 'TOKEN_URL']);
  });

  it('a trusted API host does not trust the token host', () => {
    const req = oauthReq();
    req.url = 'https://api.example.com/x';
    const u = collectUntrusted([{ name: 'o', request: req }], [{ TOKEN_URL: 'https://auth.example.com/token', CID: 'c', CSECRET: 's' }], ['https://api.example.com']);
    expect(u.map((x) => x.origin)).toEqual(['https://auth.example.com']);
  });
});
