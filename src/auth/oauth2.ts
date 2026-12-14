/**
 * OAuth2 client credentials (docs/SCHEMA_PRELAUNCH.md section 1).
 * buildTokenRequest is pure and golden-tested (test/fixtures/parity/oauth2-token.json).
 * Tokens live in memory only and are never logged or written to disk.
 */
import { createHash } from 'node:crypto';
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
  resolved: { tokenUrl: string; clientId: string; clientSecret: string; scope: string; audience: string; clientAuth: string; extraParams: [string, string][] };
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
    resolved: { tokenUrl, clientId, clientSecret, scope, audience, clientAuth, extraParams },
  };
}

export function tokenCacheKey(t: TokenRequest): string {
  const r = t.resolved;
  return createHash('sha256')
    .update(JSON.stringify([r.tokenUrl, r.clientId, r.clientSecret, r.scope, r.audience, r.clientAuth, r.extraParams]))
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

export type TokenResult = { ok: true; token: string; expiresIn?: number } | { ok: false; error: string };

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
    return { ok: true, token: o.access_token, expiresIn };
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
  return r;
}
