/**
 * OAuth2 client credentials (docs/SCHEMA_PRELAUNCH.md section 1).
 * buildTokenRequest is pure and golden-tested (test/fixtures/parity/oauth2-token.json).
 * Tokens live in memory only and are never logged or written to disk.
 */
import { createHash, randomBytes } from 'node:crypto';
import { KeyValue, OAuth2Auth } from '../model/schema';
import { substitute, VarMap } from '../model/variables';
import type { BuiltRequest } from '../http/build';
import type { Sender } from '../http/send';
import { Redactor } from '../security/redact';

export interface TokenRequest {
  method: 'POST';
  url: string;
  headers: [string, string][];
  body: string;
  missingVars: string[];
  /** Resolved values, for the cache key and secret registration. Never shown. */
  resolved: { tokenUrl: string; clientId: string; clientSecret: string; scope: string; audience: string; clientAuth: string; extraParams: [string, string][]; grant: string; authUrl: string; redirectUri: string; pkce: boolean };
}

const enabled = (kv: KeyValue) => kv.enabled !== false && kv.name.trim() !== '';

export function buildTokenRequest(auth: OAuth2Auth, maps: VarMap[]): TokenRequest {
  const missing: string[] = [];
  const sub = (s: string | undefined) => {
    const r = substitute(s ?? '', ...maps);
    for (const m of r.missing) if (!missing.includes(m)) missing.push(m);
    return r.text;
  };
  const tokenUrl = sub(auth.tokenUrl).trim();
  const clientId = sub(auth.clientId);
  const clientSecret = sub(auth.clientSecret);
  const scope = sub(auth.scope);
  const audience = sub(auth.audience);
  const clientAuth = auth.clientAuth ?? 'basic';
  const extraParams = (auth.extraParams ?? []).filter(enabled).map((kv): [string, string] => [sub(kv.name), sub(kv.value)]);
  const grant = auth.grant ?? 'client_credentials';
  const authUrl = grant === 'authorization_code' ? sub(auth.authUrl).trim() : '';
  const redirectUri = grant === 'authorization_code' ? (auth.redirectUri ?? '') : '';
  const pkce = grant === 'authorization_code' ? auth.pkce !== false : false;

  const headers: [string, string][] = [
    ['Content-Type', 'application/x-www-form-urlencoded'],
    ['Accept', 'application/json'],
  ];
  if (clientAuth === 'basic') headers.push(['Authorization', `Basic ${Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64')}`]);
  const body = new URLSearchParams();
  body.append('grant_type', 'client_credentials');
  if (clientAuth === 'body') {
    body.append('client_id', clientId);
    body.append('client_secret', clientSecret);
  }
  if (scope) body.append('scope', scope);
  if (audience) body.append('audience', audience);
  for (const [k, v] of extraParams) body.append(k, v);
  return {
    method: 'POST',
    url: tokenUrl,
    headers,
    body: body.toString(),
    missingVars: missing,
    resolved: { tokenUrl, clientId, clientSecret, scope, audience, clientAuth, extraParams, grant, authUrl, redirectUri, pkce },
  };
}

export function tokenCacheKey(t: TokenRequest): string {
  const r = t.resolved;
  return createHash('sha256')
    .update(JSON.stringify(r.grant === 'authorization_code'
      ? [r.tokenUrl, r.clientId, r.clientSecret, r.scope, r.audience, r.clientAuth, r.extraParams, r.grant, r.authUrl, r.redirectUri, r.pkce]
      : [r.tokenUrl, r.clientId, r.clientSecret, r.scope, r.audience, r.clientAuth, r.extraParams]))
    .digest('hex');
}

export const EXPIRY_SKEW_MS = 30_000;

interface CachedToken {
  token: string;
  /** Epoch ms; Infinity when the server gave no expires_in (valid until a 401). */
  expiresAt: number;
}

/** Memory-only token cache keyed by SHA-256 of the resolved token request settings. */
export class TokenCache {
  private map = new Map<string, CachedToken>();
  constructor(private now: () => number = Date.now) {}

  get(key: string): string | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    if (this.now() >= e.expiresAt) {
      this.map.delete(key);
      return undefined;
    }
    return e.token;
  }

  set(key: string, token: string, expiresInSec?: number): void {
    const expiresAt = expiresInSec === undefined ? Infinity : this.now() + expiresInSec * 1000 - EXPIRY_SKEW_MS;
    this.map.set(key, { token, expiresAt });
  }

  delete(key: string): void {
    this.map.delete(key);
  }

  clear(): number {
    const n = this.map.size;
    this.map.clear();
    return n;
  }

  get size(): number {
    return this.map.size;
  }
}

/** Per VS Code session cache (cleared on reload or by "Plainwire: Clear OAuth2 Tokens"). */
export const sessionTokenCache = new TokenCache();

export type TokenResult = { ok: true; token: string; expiresIn?: number; refreshToken?: string } | { ok: false; error: string };

const ERROR_CODE_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const PREFIX = 'oauth2 token request failed';

/** Interpret a token endpoint response. Messages never contain the body, secret or token. */
export function parseTokenResponse(status: number, bodyText: string): TokenResult {
  let json: unknown;
  try {
    json = JSON.parse(bodyText);
  } catch {
    json = undefined;
  }
  const o = typeof json === 'object' && json !== null && !Array.isArray(json) ? (json as Record<string, unknown>) : undefined;
  if (status >= 200 && status < 300 && o && typeof o.access_token === 'string' && o.access_token) {
    let expiresIn: number | undefined;
    const e = o.expires_in;
    if (typeof e === 'number' && Number.isFinite(e)) expiresIn = e;
    else if (typeof e === 'string' && /^\d+(\.\d+)?$/.test(e.trim())) expiresIn = Number(e);
    const r: TokenResult = { ok: true, token: o.access_token, expiresIn };
    if (typeof o.refresh_token === 'string' && o.refresh_token) r.refreshToken = o.refresh_token;
    return r;
  }
  const code = o && typeof o.error === 'string' && ERROR_CODE_RE.test(o.error) ? ` (${o.error})` : '';
  return { ok: false, error: `${PREFIX}: HTTP ${status}${code}` };
}

/**
 * POST the token request with the shared sender: same scheme allowlist, TLS
 * verification and size cap; redirects are NOT followed (3xx = failure).
 */
export async function fetchToken(t: TokenRequest, send: Sender, opts: { timeoutMs?: number; signal?: AbortSignal; redactor: Redactor }): Promise<TokenResult> {
  opts.redactor.add(t.resolved.clientSecret);
  const basic = t.headers.find(([k]) => k === 'Authorization');
  if (basic) opts.redactor.add(basic[1].slice('Basic '.length));
  const built: BuiltRequest = { method: 'POST', url: t.url, headers: t.headers, body: t.body, missingVars: [] };
  const res = await send(built, { timeoutMs: opts.timeoutMs, signal: opts.signal, followRedirects: false });
  if (res.error) return { ok: false, error: opts.redactor.redact(`${PREFIX}: ${res.error}`) };
  const r = parseTokenResponse(res.status, res.body);
  if (r.ok) opts.redactor.add(r.token);
  if (r.ok && r.refreshToken) opts.redactor.add(r.refreshToken);
  return r;
}

// ---------- authorization code + PKCE (docs/OAUTH2_AUTHCODE.md) ----------

const b64url = (b: Buffer): string => b.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** RFC 7636: 32 random bytes -> 43-char verifier; S256 challenge. */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: pkceChallenge(verifier) };
}

export function pkceChallenge(verifier: string): string {
  return b64url(createHash('sha256').update(verifier, 'ascii').digest());
}

export function randomState(): string {
  return b64url(randomBytes(32));
}

/** Authorization URL opened in the browser. Existing query parameters on authUrl are kept. */
export function buildAuthorizeUrl(t: TokenRequest, redirectUri: string, state: string, challenge?: string): string {
  const r = t.resolved;
  const u = new URL(r.authUrl);
  const p = u.searchParams;
  p.set('response_type', 'code');
  p.set('client_id', r.clientId);
  p.set('redirect_uri', redirectUri);
  if (r.scope) p.set('scope', r.scope);
  if (r.audience) p.set('audience', r.audience);
  p.set('state', state);
  if (challenge) {
    p.set('code_challenge', challenge);
    p.set('code_challenge_method', 'S256');
  }
  for (const [k, v] of r.extraParams) p.set(k, v);
  return u.toString();
}

/** Client authentication for code / refresh requests. Public clients (empty secret) send client_id in the body only. */
function clientAuthParts(t: TokenRequest, body: URLSearchParams): [string, string][] {
  const r = t.resolved;
  const headers: [string, string][] = [
    ['Content-Type', 'application/x-www-form-urlencoded'],
    ['Accept', 'application/json'],
  ];
  if (!r.clientSecret) body.append('client_id', r.clientId);
  else if (r.clientAuth === 'basic') headers.push(['Authorization', `Basic ${Buffer.from(`${r.clientId}:${r.clientSecret}`, 'utf8').toString('base64')}`]);
  else {
    body.append('client_id', r.clientId);
    body.append('client_secret', r.clientSecret);
  }
  return headers;
}

export function buildCodeExchange(t: TokenRequest, code: string, redirectUri: string, verifier?: string): TokenRequest {
  const body = new URLSearchParams();
  body.append('grant_type', 'authorization_code');
  body.append('code', code);
  body.append('redirect_uri', redirectUri);
  if (verifier) body.append('code_verifier', verifier);
  const headers = clientAuthParts(t, body);
  return { ...t, headers, body: body.toString() };
}

export function buildRefresh(t: TokenRequest, refreshToken: string): TokenRequest {
  const body = new URLSearchParams();
  body.append('grant_type', 'refresh_token');
  body.append('refresh_token', refreshToken);
  if (t.resolved.scope) body.append('scope', t.resolved.scope);
  const headers = clientAuthParts(t, body);
  return { ...t, headers, body: body.toString() };
}
