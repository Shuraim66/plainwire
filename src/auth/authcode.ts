/**
 * OAuth2 authorization code + PKCE with a loopback redirect (RFC 6749 4.1,
 * RFC 7636, RFC 8252 7.3). No library: the protocol is two HTTP exchanges,
 * PKCE is SHA-256 from node:crypto, and every token request goes through
 * Plainwire's own sender (TLS verification, no redirects, size cap, masking).
 *
 * - The callback server binds 127.0.0.1 (or ::1) only, accepts exactly one
 *   callback on the redirect path, and answers with a static page that never
 *   reflects request input.
 * - `state` is 256 random bits, compared in constant time.
 * - The code, verifier, tokens and client secret are registered with the
 *   redactor before anything can be logged or shown.
 */
import * as http from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { AddressInfo } from 'node:net';
import type { Sender } from '../http/send';
import { LOOPBACK_REDIRECT_RE } from '../model/schema';
import { Redactor } from '../security/redact';
import { buildAuthorizeUrl, buildCodeExchange, fetchToken, pkcePair, randomState, TokenRequest, TokenResult } from './oauth2';

export const DEFAULT_AUTH_WAIT_MS = 5 * 60_000;
const PAGE_OK = '<!doctype html><meta charset="utf-8"><title>Plainwire</title><p>Signed in. You can close this tab and return to VS Code.</p>';
const PAGE_FAIL = '<!doctype html><meta charset="utf-8"><title>Plainwire</title><p>Sign-in did not complete. Return to VS Code for details.</p>';
const ERROR_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/;

export interface AuthorizeOptions {
  /** Opens the URL in the user's browser. Resolve false if it could not be opened. */
  openBrowser: (url: string) => Promise<boolean>;
  send: Sender;
  redactor: Redactor;
  timeoutMs?: number;
  /** How long to wait for the browser callback. */
  waitMs?: number;
  signal?: AbortSignal;
}

function sameSecret(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function checkAuthUrl(u: string): string | undefined {
  let url: URL;
  try {
    url = new URL(u);
  } catch {
    return 'oauth2 authorization URL is not a valid URL';
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    return 'oauth2 authorization URL must use https (http only for localhost)';
  }
  return undefined;
}

/** Run the browser flow and exchange the code. Never throws; errors are redacted. */
export async function authorizeWithBrowser(t: TokenRequest, opts: AuthorizeOptions): Promise<TokenResult> {
  const r = t.resolved;
  opts.redactor.add(r.clientSecret);
  if (!r.authUrl) return { ok: false, error: 'oauth2 authorization URL is empty; nothing was sent' };
  const bad = checkAuthUrl(r.authUrl);
  if (bad) return { ok: false, error: bad };
  if (!r.tokenUrl) return { ok: false, error: 'oauth2 token URL is empty; nothing was sent' };

  const m = r.redirectUri ? LOOPBACK_REDIRECT_RE.exec(r.redirectUri) : null;
  if (r.redirectUri && !m) return { ok: false, error: 'oauth2 redirect URI must be a loopback URL like http://127.0.0.1:8765/callback' };
  const host = m ? (m[1] === '[::1]' ? '::1' : '127.0.0.1') : '127.0.0.1';
  const port = m ? Number(m[2]) : 0;
  const cbPath = m ? m[3] || '/' : '/callback';

  const state = randomState();
  const pk = r.pkce ? pkcePair() : undefined;
  if (pk) opts.redactor.add(pk.verifier);

  let settle: (v: { code: string } | { error: string }) => void = () => undefined;
  const done = new Promise<{ code: string } | { error: string }>((res) => (settle = res));
  let handled = false;
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Security-Policy', "default-src 'none'");
    res.setHeader('Referrer-Policy', 'no-referrer');
    const u = new URL(req.url ?? '/', 'http://127.0.0.1');
    if (req.method !== 'GET' || u.pathname !== cbPath || handled) {
      res.statusCode = 404;
      res.end();
      return;
    }
    const gotState = u.searchParams.get('state') ?? '';
    if (!sameSecret(gotState, state)) {
      // Not ours (or forged): ignore without ending the flow.
      res.statusCode = 400;
      res.end(PAGE_FAIL);
      return;
    }
    handled = true;
    const err = u.searchParams.get('error');
    const code = u.searchParams.get('code');
    if (err || !code) {
      res.statusCode = 400;
      res.end(PAGE_FAIL);
      settle({ error: `oauth2 authorization failed${err && ERROR_CODE_RE.test(err) ? ` (${err})` : ''}` });
      return;
    }
    opts.redactor.add(code);
    res.end(PAGE_OK);
    settle({ code });
  });
  const listening = await new Promise<string | undefined>((ok) => {
    server.once('error', (e) => ok(`could not listen on ${host}:${port} for the OAuth2 redirect (${(e as NodeJS.ErrnoException).code ?? 'error'})`));
    server.listen(port, host, () => ok(undefined));
  });
  if (listening) return { ok: false, error: listening };
  const actualPort = (server.address() as AddressInfo).port;
  const redirectUri = r.redirectUri || `http://127.0.0.1:${actualPort}${cbPath}`;

  const timer = setTimeout(() => settle({ error: 'oauth2 sign-in timed out (no browser callback)' }), opts.waitMs ?? DEFAULT_AUTH_WAIT_MS);
  const onAbort = () => settle({ error: 'oauth2 sign-in cancelled' });
  opts.signal?.addEventListener('abort', onAbort, { once: true });
  try {
    const opened = await opts.openBrowser(buildAuthorizeUrl(t, redirectUri, state, pk?.challenge));
    if (!opened) return { ok: false, error: 'oauth2 sign-in cancelled (browser not opened)' };
    const got = await done;
    if ('error' in got) return { ok: false, error: got.error };
    return await fetchToken(buildCodeExchange(t, got.code, redirectUri, pk?.verifier), opts.send, { timeoutMs: opts.timeoutMs, signal: opts.signal, redactor: opts.redactor });
  } finally {
    clearTimeout(timer);
    opts.signal?.removeEventListener('abort', onAbort);
    server.close();
    server.closeAllConnections?.();
  }
}
