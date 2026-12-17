/**
 * Shared connect preparation for WebSocket and SSE requests: substitute
 * {{vars}}, apply auth (basic / bearer / OAuth2 client credentials), check the
 * scheme, and register every secret the connection carries with the redactor
 * BEFORE anything can echo it (timeline, errors, URL).
 *
 * No vscode import: unit-testable.
 */
import { createPrivateKey } from 'node:crypto';
import { ApiRequest, ClientCert, clientCertProblem } from '../model/schema';
import type { FileReader } from '../http/files';
import { listVariables, looksSecret, substitute, VarMap } from '../model/variables';
import { PLAINWIRE_USER_AGENT } from '../http/autoHeaders';
import { buildRequest } from '../http/build';
import { Sender } from '../http/send';
import { buildTokenRequest, fetchToken, TokenCache, tokenCacheKey } from '../auth/oauth2';
import { Redactor } from '../security/redact';

export interface PreparedStream {
  /** Final URL (not redacted: used to connect). */
  url: string;
  headers: [string, string][];
  subprotocols: string[];
  missingVars: string[];
  verifyTls: boolean;
  timeoutMs: number;
  /** gRPC mTLS: PEM client certificate / key (decrypted) / extra CA. Never logged. */
  tls?: { cert?: Buffer; key?: Buffer; ca?: Buffer };
}

export type PrepareResult = { ok: true; value: PreparedStream } | { ok: false; error: string; missingVars: string[] };

/** Header names whose values are always treated as secrets. */
const SENSITIVE_HEADER = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|apikey|x-auth-token)$|key|token|secret|auth|password|session/i;

export interface PrepareOptions {
  timeoutMs: number;
  allowUnresolved?: boolean;
  redactor: Redactor;
  cache: TokenCache;
  /** HTTP sender used only for the OAuth2 token endpoint. */
  send: Sender;
  signal?: AbortSignal;
  /** Reads client certificate files (gRPC mTLS). Without it, mTLS requests are not connected. */
  readFile?: FileReader;
}

/** Register request-derived secrets: secret-looking variable values, auth credentials, sensitive header values. */
export function registerStreamSecrets(req: ApiRequest, maps: VarMap[], headers: [string, string][], redactor: Redactor): void {
  for (const name of listVariables(JSON.stringify(req))) {
    if (!looksSecret(name)) continue;
    const m = maps.find((x) => Object.prototype.hasOwnProperty.call(x, name));
    if (m) redactor.add(m[name]);
  }
  for (const [k, v] of headers) {
    if (!SENSITIVE_HEADER.test(k)) continue;
    redactor.add(v);
    const sp = v.indexOf(' ');
    // "Bearer xyz" / "Basic abc": the credential part alone too.
    if (sp > 0) redactor.add(v.slice(sp + 1).trim());
    const basic = /^Basic\s+(.+)$/i.exec(v);
    if (basic) {
      try {
        const dec = Buffer.from(basic[1], 'base64').toString('utf8');
        const i = dec.indexOf(':');
        if (i >= 0) redactor.add(dec.slice(i + 1));
      } catch {
        /* not base64 */
      }
    }
  }
}

/**
 * Masking for a message the user typed in their own panel: only the values of the secret-looking
 * {{variables}} the typed template uses are masked; the rest is shown as typed (not the whole
 * session redactor, which would also hide literal text that happens to equal a known token).
 */
export function typedMessageMask(templates: string[], maps: VarMap[]): (s: string) => string {
  const r = new Redactor();
  for (const name of listVariables(templates.join('\n'))) {
    if (!looksSecret(name)) continue;
    const m = maps.find((x) => Object.prototype.hasOwnProperty.call(x, name));
    if (m) r.add(m[name], JSON.stringify(m[name]).slice(1, -1));
  }
  return r.redact;
}

export async function prepareStream(req: ApiRequest, maps: VarMap[], opts: PrepareOptions): Promise<PrepareResult> {
  const built = buildRequest({ ...req, method: 'GET', body: { type: 'none' } }, maps);
  const missing = [...built.missingVars];
  const kindLabel = req.protocol === 'grpc' ? 'gRPC' : req.protocol === 'socketio' ? 'Socket.IO' : req.protocol === 'sse' ? 'SSE' : 'WebSocket';
  if (req.auth.type === 'awsv4' || req.auth.type === 'digest') {
    return { ok: false, error: `${req.auth.type === 'awsv4' ? 'AWS Signature v4' : 'Digest'} auth is not supported for ${kindLabel} requests yet; not connected.`, missingVars: missing };
  }
  let tls: PreparedStream['tls'];
  const cc = req.settings?.clientCert;
  if (cc) {
    if (req.protocol !== 'grpc') return { ok: false, error: `Client certificates (mTLS) are not supported for ${kindLabel} requests yet; not connected.`, missingVars: missing };
    const r = grpcClientTls(cc, maps, opts);
    if ('error' in r) return { ok: false, error: r.error, missingVars: missing };
    tls = r.tls;
  }
  let url = built.url;
  if (!url) return { ok: false, error: 'URL is empty.', missingVars: missing };
  const want = req.protocol === 'websocket' ? ['ws:', 'wss:'] : req.protocol === 'grpc' ? ['grpc:', 'grpcs:'] : req.protocol === 'socketio' ? ['http:', 'https:', 'ws:', 'wss:'] : ['http:', 'https:'];
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, error: `Invalid URL.`, missingVars: missing };
  }
  if (req.protocol === 'websocket' && !/^[a-z][a-z0-9+.-]*:\/\//i.test(substitute(req.url.trim(), ...maps).text)) {
    // Scheme-less URL in a WebSocket request (buildRequest added http://): ws:// is meant.
    url = url.replace(/^http:/i, 'ws:');
    u = new URL(url);
  }
  if (!want.includes(u.protocol)) {
    const exp = req.protocol === 'websocket' ? 'ws:// or wss://' : req.protocol === 'grpc' ? 'grpc:// (plaintext) or grpcs:// (TLS)' : req.protocol === 'socketio' ? 'http(s):// or ws(s)://' : 'http:// or https://';
    const label = req.protocol === 'websocket' ? 'WebSocket' : req.protocol === 'grpc' ? 'gRPC' : req.protocol === 'socketio' ? 'Socket.IO' : 'SSE';
    return { ok: false, error: `Unsupported URL scheme "${u.protocol}" for a ${label} request - use ${exp}.`, missingVars: missing };
  }
  const headers = built.headers.slice();
  registerStreamSecrets(req, maps, headers, opts.redactor);

  if (req.auth.type === 'oauth2') {
    const tok = buildTokenRequest(req.auth, maps);
    for (const m of tok.missingVars) if (!missing.includes(m)) missing.push(m);
    if (tok.missingVars.length) return { ok: false, error: `oauth2 settings use unresolved variables: ${tok.missingVars.map((v) => `{{${v}}}`).join(', ')}; not connected`, missingVars: missing };
    opts.redactor.add(tok.resolved.clientSecret);
    if (!tok.url) return { ok: false, error: 'oauth2 token URL is empty; not connected', missingVars: missing };
    const key = tokenCacheKey(tok);
    let token = opts.cache.get(key);
    if (!token) {
      const r = await fetchToken(tok, opts.send, { timeoutMs: opts.timeoutMs, signal: opts.signal, redactor: opts.redactor });
      if (!r.ok) return { ok: false, error: r.error, missingVars: missing };
      opts.cache.set(key, r.token, r.expiresIn);
      token = r.token;
    }
    opts.redactor.add(token);
    for (let i = headers.length - 1; i >= 0; i--) if (headers[i][0].toLowerCase() === 'authorization') headers.splice(i, 1);
    headers.push(['Authorization', `Bearer ${token}`]);
  }
  if (missing.length && !opts.allowUnresolved) {
    return { ok: false, error: `Unresolved variables: ${missing.map((v) => `{{${v}}}`).join(', ')}; not connected.`, missingVars: missing };
  }
  if (req.protocol === 'sse') {
    if (!headers.some(([k]) => k.toLowerCase() === 'accept')) headers.push(['Accept', 'text/event-stream']);
    if (!headers.some(([k]) => k.toLowerCase() === 'cache-control')) headers.push(['Cache-Control', 'no-cache']);
    // Same User-Agent as HTTP sends (Node's fetch would send "node").
    if (!headers.some(([k]) => k.toLowerCase() === 'user-agent')) headers.push(['User-Agent', PLAINWIRE_USER_AGENT]);
  }
  const st = req.settings ?? {};
  return {
    ok: true,
    value: {
      url,
      headers,
      subprotocols: req.protocol === 'websocket' ? [...(req.websocket?.subprotocols ?? [])] : [],
      missingVars: missing,
      verifyTls: st.verifySsl !== false,
      timeoutMs: st.timeoutMs ?? opts.timeoutMs,
      ...(tls ? { tls } : {}),
    },
  };
}

/** gRPC mTLS material from settings.clientCert: PEM only (grpc-js has no PKCS#12); an encrypted key is decrypted in memory. */
function grpcClientTls(cc: ClientCert, maps: VarMap[], opts: PrepareOptions): { tls: NonNullable<PreparedStream['tls']> } | { error: string } {
  const problem = clientCertProblem(cc);
  if (problem) return { error: `Client certificate settings: ${problem}; not connected.` };
  if (cc.pfx) return { error: 'gRPC client certificates must be PEM cert + key files (PKCS#12 / .pfx is not supported by the gRPC library); convert with: openssl pkcs12 -in cert.pfx -out cert.pem -clcerts -nokeys && openssl pkcs12 -in cert.pfx -out key.pem -nocerts -nodes. Not connected.' };
  if (!opts.readFile) return { error: 'Client certificate files can only be read when connecting from the editor; not connected.' };
  const sub = (v?: string) => (v ? substitute(v, ...maps) : undefined);
  const parts = { cert: sub(cc.cert), key: sub(cc.key), ca: sub(cc.ca), pass: sub(cc.passphrase) };
  const miss = Object.values(parts).flatMap((p) => p?.missing ?? []);
  if (miss.length) return { error: `Client certificate settings use unresolved ${[...new Set(miss)].map((v) => `{{${v}}}`).join(', ')}; not connected.` };
  if (parts.pass?.text) opts.redactor.add(parts.pass.text);
  const out: NonNullable<PreparedStream['tls']> = {};
  try {
    if (parts.cert) out.cert = Buffer.from(opts.readFile(parts.cert.text.trim()).data);
    if (parts.ca) out.ca = Buffer.from(opts.readFile(parts.ca.text.trim()).data);
    if (parts.key) {
      const raw = Buffer.from(opts.readFile(parts.key.text.trim()).data);
      // grpc-js needs an unencrypted PEM key: decrypt (in memory) when a passphrase is set or the key is encrypted.
      out.key = parts.pass?.text || /ENCRYPTED/.test(raw.toString('latin1'))
        ? Buffer.from(createPrivateKey({ key: raw, passphrase: parts.pass?.text ?? '' }).export({ type: 'pkcs8', format: 'pem' }) as string)
        : raw;
    }
  } catch (e) {
    return { error: `Client certificate: ${opts.redactor.redact((e as Error).message)}; not connected.` };
  }
  return { tls: out };
}
