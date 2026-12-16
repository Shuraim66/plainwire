/** Execute a BuiltRequest with Node's built-in fetch. User-initiated only. */
import { BuiltRequest, headerProblem } from './build';
import { PLAINWIRE_USER_AGENT } from './autoHeaders';
import { CookieJar, mergeCookieHeader } from './cookies';
import { getProxyConfig, proxyConnector, ProxyConfig, proxyFor } from './proxy';

export interface ResponseData {
  ok: boolean;
  status: number;
  statusText: string;
  timeMs: number;
  sizeBytes: number;
  headers: [string, string][];
  contentType: string;
  body: string;
  /** Body was binary and is not shown as text. */
  binary: boolean;
  truncated: boolean;
  error?: string;
}

export interface SendOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** false: return a 3xx as-is instead of following it (OAuth2 token endpoint). Default true. */
  followRedirects?: boolean;
  /**
   * Cookie jar: matching cookies are added on every hop (computed per hop URL,
   * so a cross-domain redirect never receives the first host's cookies), and
   * Set-Cookie from every hop is stored. Omitted: no cookie handling.
   */
  cookieJar?: CookieJar;
  /** Called after Set-Cookie changed the jar (persist it). */
  onCookiesChanged?: () => void;
  /** Maximum redirect hops followed. Default 10. */
  maxRedirects?: number;
  /**
   * false: TLS certificate verification is OFF for this send only (explicit
   * per-request setting; callers must surface a warning). Default true.
   */
  verifyTls?: boolean;
  /** Client certificate (mTLS) and extra CA for this send. Contents never logged. */
  tls?: TlsMaterial;
  /** A caller-owned undici dispatcher (NTLM: one keep-alive connection for the whole handshake). Not closed here. */
  dispatcher?: unknown;
  /** Proxy for this send. Omitted: the process-wide setting (setProxyConfig). null: no proxy. */
  proxy?: ProxyConfig | null;
}

/** True when the config can route some URL through a proxy (explicit URL, or env vars when allowed). */
export function proxyConfigured(cfg: ProxyConfig | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
  if (!cfg) return false;
  if (cfg.url && cfg.url.trim()) return true;
  if (cfg.useEnv === false) return false;
  return ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY'].some((k) => (env[k] ?? env[k.toLowerCase()] ?? '').trim() !== '');
}

function tlsConnectOpts(verifyTls: boolean, m?: TlsMaterial, roots?: readonly string[]): Record<string, unknown> {
  const connect: Record<string, unknown> = { rejectUnauthorized: verifyTls };
  if (m) {
    if (m.pfx) connect.pfx = Buffer.from(m.pfx);
    if (m.cert) connect.cert = Buffer.from(m.cert);
    if (m.key) connect.key = Buffer.from(m.key);
    if (m.passphrase) connect.passphrase = m.passphrase;
    if (m.ca && roots) connect.ca = [...roots, Buffer.from(m.ca).toString('utf8')];
  }
  return connect;
}

/**
 * A one-off Agent whose connections go through the proxy (bypassed hosts connect
 * directly). TLS to the target uses the same verifyTls / client certificate as a
 * direct send. Closed by the caller. `single`: one keep-alive connection (NTLM).
 */
export async function proxyDispatcher(cfg: ProxyConfig, verifyTls: boolean, m?: TlsMaterial, single = false): Promise<{ close?: () => Promise<void> }> {
  const Agent = await agentClass();
  const tls = await import('node:tls');
  const connect = proxyConnector(cfg, tlsConnectOpts(verifyTls, m, tls.rootCertificates));
  return new Agent(single ? { connections: 1, pipelining: 1, keepAliveTimeout: 30_000, connect } : { connect });
}

/** File contents read by the caller (settings.clientCert). */
export interface TlsMaterial {
  cert?: Uint8Array;
  key?: Uint8Array;
  pfx?: Uint8Array;
  passphrase?: string;
  ca?: Uint8Array;
}

export type Sender = (req: BuiltRequest, opts?: SendOptions) => Promise<ResponseData>;

const MAX_TEXT = 5 * 1024 * 1024;

function isTextual(ct: string): boolean {
  if (!ct) return true;
  return /^(text\/|application\/(json|xml|javascript|x-www-form-urlencoded|graphql|ld\+json|problem\+json|[a-z.+-]*\+(json|xml)))|image\/svg\+xml/i.test(ct);
}

/** Hard cap on bytes read from a response (after decompression). Protects the extension host. */
export const MAX_BODY_BYTES = 50 * 1024 * 1024;
const MAX_REDIRECTS = 10;
/** Headers safe to keep when a redirect changes origin. Everything else (auth, API keys, cookies, custom headers) is dropped. */
const CROSS_ORIGIN_SAFE = new Set(['accept', 'accept-language', 'user-agent', 'content-type', 'cache-control']);

export function checkScheme(url: URL): void {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error(`Unsupported URL scheme "${url.protocol}" - only http and https are allowed`);
}

/** Decide the next hop of a redirect. Exported for tests. */
export function redirectHop(from: URL, location: string, status: number, method: string, headers: [string, string][], body: BuiltRequest['body']) {
  const to = new URL(location, from);
  checkScheme(to);
  if (from.protocol === 'https:' && to.protocol === 'http:') throw new Error(`Refused redirect from https to http (${to.origin})`);
  let nextHeaders = headers.slice();
  if (to.origin !== from.origin) nextHeaders = headers.filter(([k]) => CROSS_ORIGIN_SAFE.has(k.toLowerCase()));
  let nextMethod = method;
  let nextBody = body;
  if (status === 303 || ((status === 301 || status === 302) && method === 'POST')) {
    nextMethod = method === 'HEAD' ? 'HEAD' : 'GET';
    nextBody = undefined;
    nextHeaders = nextHeaders.filter(([k]) => !/^content-(type|length)$/i.test(k));
  }
  return { url: to, method: nextMethod, headers: nextHeaders, body: nextBody };
}

async function readCapped(res: Response, cap: number): Promise<{ buf: Buffer; capped: boolean }> {
  if (!res.body) return { buf: Buffer.alloc(0), capped: false };
  const chunks: Buffer[] = [];
  let total = 0;
  const reader = res.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > cap) {
      chunks.push(Buffer.from(value.subarray(0, value.byteLength - (total - cap))));
      await reader.cancel().catch(() => undefined);
      return { buf: Buffer.concat(chunks), capped: true };
    }
    chunks.push(Buffer.from(value));
  }
  return { buf: Buffer.concat(chunks), capped: false };
}

const GLOBAL_DISPATCHER = Symbol.for('undici.globalDispatcher.1');
let insecureDispatcher: unknown;

/**
 * An undici Agent with certificate verification off, built from the class of
 * Node's own global fetch dispatcher (no extra dependency). Only used when a
 * request explicitly sets settings.verifySsl = false. Throws (fail closed:
 * nothing is sent) when the runtime does not expose it.
 */
export async function getInsecureDispatcher(): Promise<unknown> {
  if (insecureDispatcher) return insecureDispatcher;
  const g = globalThis as Record<symbol, unknown>;
  if (!g[GLOBAL_DISPATCHER]) await fetch('data:,').catch(() => undefined); // initialises the default Agent
  const d = g[GLOBAL_DISPATCHER] as { constructor?: new (o: unknown) => unknown } | undefined;
  if (!d || typeof d.constructor !== 'function' || d.constructor.name !== 'Agent') {
    throw new Error('TLS verification could not be turned off in this runtime; the request was not sent. Turn "Verify TLS certificate" back on.');
  }
  insecureDispatcher = new d.constructor({ connect: { rejectUnauthorized: false } });
  return insecureDispatcher;
}

function agentClass(): Promise<new (o: unknown) => { close?: () => Promise<void> }> {
  return (async () => {
    const g = globalThis as Record<symbol, unknown>;
    if (!g[GLOBAL_DISPATCHER]) await fetch('data:,').catch(() => undefined);
    const d = g[GLOBAL_DISPATCHER] as { constructor?: new (o: unknown) => { close?: () => Promise<void> } } | undefined;
    if (!d || typeof d.constructor !== 'function' || d.constructor.name !== 'Agent') {
      throw new Error('Client certificates are not supported in this runtime; the request was not sent.');
    }
    return d.constructor;
  })();
}

/**
 * A one-off undici Agent presenting a client certificate (and optional extra
 * CA, added to Node's default roots). Verification stays as requested.
 */
export async function clientCertDispatcher(m: TlsMaterial, verifyTls: boolean): Promise<{ close?: () => Promise<void> }> {
  const Agent = await agentClass();
  const tls = await import('node:tls');
  const connect: Record<string, unknown> = { rejectUnauthorized: verifyTls };
  if (m.pfx) connect.pfx = Buffer.from(m.pfx);
  if (m.cert) connect.cert = Buffer.from(m.cert);
  if (m.key) connect.key = Buffer.from(m.key);
  if (m.passphrase) connect.passphrase = m.passphrase;
  if (m.ca) connect.ca = [...tls.rootCertificates, Buffer.from(m.ca).toString('utf8')];
  return new Agent({ connect });
}

/**
 * A one-connection keep-alive undici Agent (NTLM authenticates the TCP
 * connection, so negotiate and authenticate must share it). TLS options as
 * for a normal send. The caller closes it.
 */
export async function singleConnectionDispatcher(verifyTls: boolean, m?: TlsMaterial): Promise<{ close?: () => Promise<void> }> {
  const cfg = getProxyConfig();
  if (proxyConfigured(cfg)) return proxyDispatcher(cfg!, verifyTls, m, true);
  const Agent = await agentClass();
  const connect: Record<string, unknown> = { rejectUnauthorized: verifyTls };
  if (m) {
    const tls = await import('node:tls');
    if (m.pfx) connect.pfx = Buffer.from(m.pfx);
    if (m.cert) connect.cert = Buffer.from(m.cert);
    if (m.key) connect.key = Buffer.from(m.key);
    if (m.passphrase) connect.passphrase = m.passphrase;
    if (m.ca) connect.ca = [...tls.rootCertificates, Buffer.from(m.ca).toString('utf8')];
  }
  return new Agent({ connections: 1, pipelining: 1, keepAliveTimeout: 30_000, connect });
}

export const sendRequest: Sender = async (req, opts = {}) => {
  const started = performance.now();
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`Timed out after ${opts.timeoutMs ?? 30000} ms`)), opts.timeoutMs ?? 30000);
  opts.signal?.addEventListener('abort', () => ctrl.abort(new Error('Cancelled')));
  let oneOff: { close?: () => Promise<void> } | undefined;
  try {
    let url = new URL(req.url);
    checkScheme(url);
    let method = req.method;
    const bad = headerProblem(req.headers);
    if (bad) throw Object.assign(new Error(bad), { local: true });
    let hdrs: [string, string][] = req.headers.slice();
    // Our own User-Agent instead of Node fetch's generic "node" (shown in the Headers tab).
    if (!hdrs.some(([k]) => k.toLowerCase() === 'user-agent')) hdrs.push(['User-Agent', PLAINWIRE_USER_AGENT]);
    let body = req.body;
    let res: Response;
    const maxRedirects = opts.maxRedirects ?? MAX_REDIRECTS;
    const extra: Record<string, unknown> = {};
    const proxy = opts.proxy === undefined ? getProxyConfig() : opts.proxy;
    if (opts.dispatcher) extra.dispatcher = opts.dispatcher;
    else if (proxyConfigured(proxy)) {
      try {
        proxyFor(url, proxy!); // a malformed proxy URL stops the send (never silently direct)
        oneOff = await proxyDispatcher(proxy!, opts.verifyTls !== false, opts.tls);
      } catch (e) {
        throw Object.assign(new Error(`${(e as Error).message}. Nothing was sent.`), { local: true });
      }
      extra.dispatcher = oneOff;
    } else if (opts.tls) {
      try {
        oneOff = await clientCertDispatcher(opts.tls, opts.verifyTls !== false);
      } catch (e) {
        throw Object.assign(new Error(`Client certificate could not be loaded: ${(e as Error).message}. Nothing was sent.`), { local: true });
      }
      extra.dispatcher = oneOff;
    } else if (opts.verifyTls === false) extra.dispatcher = await getInsecureDispatcher();
    for (let hop = 0; ; hop++) {
      const jar = opts.cookieJar;
      const sendHeaders = jar ? mergeCookieHeader(hdrs, jar.header(url)) : hdrs;
      res = await fetch(url, { method, headers: sendHeaders, body, redirect: 'manual', signal: ctrl.signal, ...extra } as RequestInit);
      if (jar && jar.store(url, res.headers.getSetCookie())) opts.onCookiesChanged?.();
      const loc = res.headers.get('location');
      if (res.status < 300 || res.status > 399 || res.status === 304 || !loc || opts.followRedirects === false) break;
      if (hop >= maxRedirects) throw new Error(`Too many redirects (more than ${maxRedirects}; per-request limit in Settings)`);
      await res.body?.cancel().catch(() => undefined);
      ({ url, method, headers: hdrs, body } = redirectHop(url, loc, res.status, method, hdrs, body));
    }
    const { buf, capped } = await readCapped(res, MAX_BODY_BYTES);
    const timeMs = Math.round(performance.now() - started);
    const headers: [string, string][] = [];
    res.headers.forEach((v, k) => headers.push([k, v]));
    const ct = res.headers.get('content-type') ?? '';
    const textual = isTextual(ct);
    const truncated = capped || (textual && buf.length > MAX_TEXT);
    return {
      ok: res.ok,
      status: res.status,
      statusText: res.statusText,
      timeMs,
      sizeBytes: buf.length,
      headers,
      contentType: ct,
      body: textual ? buf.subarray(0, MAX_TEXT).toString('utf8') : '',
      binary: !textual,
      truncated,
    };
  } catch (e) {
    const err = e as Error & { cause?: Error };
    const reason = (err as { local?: boolean }).local ? err.message : ctrl.signal.aborted && ctrl.signal.reason instanceof Error ? ctrl.signal.reason.message : friendlyNetworkError(err);
    return {
      ok: false,
      status: 0,
      statusText: 'Error',
      timeMs: Math.round(performance.now() - started),
      sizeBytes: 0,
      headers: [],
      contentType: '',
      body: '',
      binary: false,
      truncated: false,
      error: reason,
    };
  } finally {
    clearTimeout(timer);
    void oneOff?.close?.().catch(() => undefined);
  }
};

/**
 * Plain-language headline for a fetch failure, technical detail second.
 * "Could not find host api.example.com (DNS lookup failed). Detail: getaddrinfo ENOTFOUND api.example.com"
 */
export function friendlyNetworkError(e: Error): string {
  const err = e as Error & { cause?: Error & { code?: string; hostname?: string; host?: string } };
  const c = err.cause;
  const raw = c?.message ?? err.message;
  const code = (c?.code ?? '').toUpperCase();
  const host = c?.hostname ?? c?.host;
  const at = host ? ` ${host}` : '';
  let head: string | undefined;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN' || /getaddrinfo/i.test(raw)) head = `Could not find host${at} (DNS lookup failed). Check the URL or your network.`;
  else if (code === 'ECONNREFUSED') head = `Connection refused${at ? ' by' + at : ''}. Is the server running on that port?`;
  else if (code === 'UND_ERR_CONNECT_TIMEOUT' || code === 'ETIMEDOUT' || /connect timeout/i.test(raw)) head = `Connection timed out${at ? ' reaching' + at : ''}. The server did not answer.`;
  else if (code === 'ECONNRESET' || code === 'UND_ERR_SOCKET') head = 'The connection was closed by the server before a response arrived.';
  else if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') head = `Network unreachable${at ? ' for' + at : ''}. Check your connection or VPN.`;
  else if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code) || /certificate|ssl|tls/i.test(raw)) head = 'TLS/certificate check failed: the server certificate is not trusted for this host. Verification stays on; fix the certificate, or for a test server you trust turn off "Verify TLS certificate" for this request only (Settings tab).';
  if (!head) return raw;
  return `${head} Detail: ${raw}`;
}
