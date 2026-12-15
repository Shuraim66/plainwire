// Headers Plainwire (and Node's fetch underneath it) add to an HTTP request on
// top of the ones in the Headers tab. Pure: shown read-only in the editor's
// Headers tab ("Auto-generated"), unit-tested in test/autoHeaders.test.ts.
//
// Source of truth, verified on the wire (Node 24.5 and VS Code's own Electron
// Node 24.22, 2026-12-15): undici's fetch adds Host, Connection: keep-alive,
// Accept: */*, Accept-Language: *, Sec-Fetch-Mode: cors, Accept-Encoding:
// gzip, deflate, Content-Length and, for URLSearchParams/FormData bodies, the
// Content-Type. Plainwire adds Content-Type for the other body types,
// User-Agent (sendRequest), Authorization from the Auth tab and Cookie from
// the cookie jar. Keep in sync with src/http/build.ts, src/http/send.ts and
// src/auth/execute.ts.
import { ApiRequest } from '../model/schema';
import { VarMap } from '../model/variables';
import { buildRequest } from './build';
import { contentTypeFor } from '../model/bodyFormat';

/** Sent by sendRequest when the request has no User-Agent header. Must match package.json "version". */
export const PLAINWIRE_USER_AGENT = 'Plainwire/0.1.0';

export interface AutoHeader {
  name: string;
  /** Value that is sent, a <placeholder> for values only known at send time, or a masked value. */
  value: string;
  /** A header in the Headers tab with this name is sent instead of this one. */
  overridden?: boolean;
  /** Short explanation (where it comes from, or what happens to the user's header). */
  note?: string;
}

const MASK = '••••••';
const BODY_METHODS_ZERO_LENGTH = new Set(['POST', 'PUT', 'PATCH']);

function maskCookies(header: string): string {
  return header.split(/;\s*/).filter(Boolean).map((p) => `${p.split('=')[0]}=${MASK}`).join('; ');
}

/**
 * Auto headers for an HTTP request (protocol http only; [] otherwise), in the
 * order they are listed. `cookieHeader` is what the cookie jar would send to
 * this URL (undefined when the jar is off or empty for it). Secrets never
 * appear: Authorization and Cookie values are masked.
 */
export function autoHeaders(req: ApiRequest, maps: VarMap[], opts: { cookieHeader?: string } = {}): AutoHeader[] {
  if (req.protocol === 'websocket' || req.protocol === 'sse') return streamAutoHeaders(req, maps);
  if (req.protocol && req.protocol !== 'http') return [];
  const built = buildRequest(req, maps);
  const explicit = req.headers.filter((h) => h.enabled !== false && h.name.trim() !== '');
  const own = new Set(explicit.map((h) => h.name.trim().toLowerCase()));
  // build.ts lists the Headers tab rows first, then the ones it adds.
  const added = (name: string) => built.headers.slice(explicit.length).find(([k]) => k.toLowerCase() === name);
  const out: AutoHeader[] = [];
  const add = (name: string, value: string, note?: string, overridable = true) => {
    const h: AutoHeader = { name, value };
    if (overridable && own.has(name.toLowerCase())) h.overridden = true;
    if (note) h.note = note;
    out.push(h);
  };

  let host = '<from the URL>';
  try { if (built.url) host = new URL(built.url).host || host; } catch { /* invalid URL: placeholder */ }
  add('Host', host, own.has('host') ? 'Your Host header is not sent: Node\'s fetch always uses the URL host.' : 'From the URL', false);
  add('User-Agent', PLAINWIRE_USER_AGENT, 'Plainwire');
  add('Accept', '*/*', 'Node\'s fetch');
  add('Accept-Encoding', 'gzip, deflate', 'Node\'s fetch (responses are decompressed)');
  add('Accept-Language', '*', 'Node\'s fetch');
  add('Sec-Fetch-Mode', 'cors', 'Node\'s fetch');
  add('Connection', 'keep-alive', 'Node\'s fetch');

  // Content-Type: build.ts adds it for string/binary bodies; fetch adds it for form bodies.
  const b = req.body;
  const noBody = req.method === 'GET' || req.method === 'HEAD';
  if (b.type === 'form-urlencoded' && !noBody) add('Content-Type', 'application/x-www-form-urlencoded;charset=UTF-8', 'From the body type (Node\'s fetch)');
  else if (b.type === 'form-data' && !noBody) add('Content-Type', 'multipart/form-data; boundary=<generated when the request is sent>', 'From the body type (Node\'s fetch)');
  else if (b.type !== 'none' && b.type !== 'form-urlencoded' && b.type !== 'form-data') {
    const ct = added('content-type')?.[1] ?? (own.has('content-type') ? contentTypeFor(b.type) : undefined);
    if (ct) add('Content-Type', ct, 'From the body type');
  }

  // Content-Length: fetch computes it; POST/PUT/PATCH without a body send 0.
  const body = built.body;
  const empty = body === undefined || (typeof body === 'string' && body.length === 0);
  const clNote = own.has('content-length') ? 'Yours is sent and must match the body exactly, or the send fails.' : undefined;
  // File bodies are only read at send time, so the preview has no body for them yet.
  const fileBody = !noBody && (b.type === 'binary' || b.type === 'form-data');
  if (!empty || fileBody) add('Content-Length', '<calculated when the request is sent>', clNote);
  else if (BODY_METHODS_ZERO_LENGTH.has(req.method)) add('Content-Length', '0', clNote ?? 'No body');

  // Authorization from the Auth tab.
  const a = req.auth;
  switch (a.type) {
    case 'basic': add('Authorization', `Basic ${MASK}`, 'Auth tab (Basic)'); break;
    case 'bearer': {
      const prefix = a.prefix === undefined ? 'Bearer' : a.prefix;
      add('Authorization', prefix ? `${prefix} ${MASK}` : MASK, 'Auth tab (Bearer)');
      break;
    }
    case 'digest':
      add('Authorization', `Digest ${MASK}`, 'Auth tab (Digest): sent on a second try after the server answers 401 with a challenge');
      break;
    case 'oauth2':
      add('Authorization', `Bearer ${MASK}`, own.has('authorization') ? 'Auth tab (OAuth2) replaces your Authorization header' : 'Auth tab (OAuth2): token from the token endpoint', false);
      break;
    case 'awsv4': {
      const note = 'Auth tab (AWS Signature v4), signed when sent';
      add('Authorization', `AWS4-HMAC-SHA256 Credential=${MASK}`, own.has('authorization') ? 'Auth tab (AWS Signature v4) replaces your Authorization header' : note, false);
      add('X-Amz-Date', '<signing time>', own.has('x-amz-date') ? 'Replaces yours (AWS Signature v4)' : note, false);
      if (a.sessionToken && a.sessionToken.trim()) add('X-Amz-Security-Token', MASK, note, false);
      if ((a.service || '').trim().toLowerCase() === 's3') add('X-Amz-Content-Sha256', '<SHA-256 of the body>', note, false);
      break;
    }
  }

  if (opts.cookieHeader) add('Cookie', maskCookies(opts.cookieHeader), own.has('cookie') ? 'Cookie jar: merged into yours (your cookie wins on a name clash)' : 'Cookie jar', false);
  return out;
}

/**
 * WebSocket handshake / SSE request headers added on top of the Headers tab
 * (checked on the wire in test/autoHeaders-stream.test.ts). WebSocket: the
 * `ws` client's upgrade headers. SSE: Node's fetch defaults plus the
 * Accept / Cache-Control / User-Agent Plainwire sets. Socket.IO and gRPC are
 * not listed (engine.io and HTTP/2 add their own).
 */
function streamAutoHeaders(req: ApiRequest, maps: VarMap[]): AutoHeader[] {
  const built = buildRequest({ ...req, method: 'GET', body: { type: 'none' } }, maps);
  const own = new Set(req.headers.filter((h) => h.enabled !== false && h.name.trim() !== '').map((h) => h.name.trim().toLowerCase()));
  const out: AutoHeader[] = [];
  const add = (name: string, value: string, note?: string, overridable = true) => {
    const h: AutoHeader = { name, value };
    if (overridable && own.has(name.toLowerCase())) h.overridden = true;
    if (note) h.note = note;
    out.push(h);
  };
  let host = '<from the URL>';
  try { if (built.url) host = new URL(built.url.replace(/^ws(s?):/i, 'http$1:')).host || host; } catch { /* placeholder */ }
  if (req.protocol === 'websocket') {
    const ws = 'WebSocket handshake (ws library); yours is not sent';
    add('Host', host, 'From the URL', false);
    add('Connection', 'Upgrade', ws, false);
    add('Upgrade', 'websocket', ws, false);
    add('Sec-WebSocket-Version', '13', ws, false);
    add('Sec-WebSocket-Key', '<random, generated per connection>', ws, false);
    const subs = req.websocket?.subprotocols ?? [];
    if (subs.length) add('Sec-WebSocket-Protocol', subs.join(','), 'Settings tab: subprotocols', false);
  } else {
    add('Host', host, 'From the URL', false);
    add('User-Agent', PLAINWIRE_USER_AGENT, 'Plainwire');
    add('Accept', 'text/event-stream', 'Plainwire (SSE)');
    add('Cache-Control', 'no-cache', 'Plainwire (SSE)');
    add('Accept-Encoding', 'gzip, deflate', 'Node\'s fetch');
    add('Accept-Language', '*', 'Node\'s fetch');
    add('Sec-Fetch-Mode', 'cors', 'Node\'s fetch');
    add('Connection', 'keep-alive', 'Node\'s fetch');
  }
  const a = req.auth;
  if (a.type === 'basic') add('Authorization', `Basic ${MASK}`, 'Auth tab (Basic)');
  else if (a.type === 'bearer') {
    const prefix = a.prefix === undefined ? 'Bearer' : a.prefix;
    add('Authorization', prefix ? `${prefix} ${MASK}` : MASK, 'Auth tab (Bearer)');
  } else if (a.type === 'oauth2') add('Authorization', `Bearer ${MASK}`, 'Auth tab (OAuth2) replaces your Authorization header', false);
  return out;
}
