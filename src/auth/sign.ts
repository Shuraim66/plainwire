/**
 * Request-signing auth types that need the final request bytes or a server
 * challenge: AWS Signature Version 4 (via the `aws4` library, MIT) and HTTP
 * Digest (RFC 7616 / 2617, hashes from node:crypto). No vscode import.
 *
 * Mirrored in cli/internal/sign (Go: aws-sdk-go-v2 signer, icholy/digest).
 */
import { createHash, randomBytes } from 'node:crypto';
import aws4 from 'aws4';
import type { BuiltRequest } from '../http/build';

export interface AwsV4Creds {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string;
  region: string;
  service: string;
}

/**
 * Materialise the body as bytes (FormData/URLSearchParams included) so the
 * payload hash covers exactly what is sent, and pick up the multipart
 * Content-Type with its boundary.
 */
export async function materializeBody(built: BuiltRequest): Promise<{ bytes?: Uint8Array; contentType?: string }> {
  const b = built.body;
  if (b === undefined) return {};
  if (typeof b === 'string') return { bytes: new TextEncoder().encode(b) };
  if (b instanceof Uint8Array) return { bytes: b };
  const r = new Response(b as BodyInit);
  return { bytes: new Uint8Array(await r.arrayBuffer()), contentType: r.headers.get('content-type') ?? undefined };
}

const SIGNED_OUT = new Set(['authorization', 'x-amz-date', 'x-amz-security-token', 'x-amz-content-sha256', 'host']);

/**
 * Sign with SigV4. Returns a new BuiltRequest whose body is the exact signed
 * bytes. Existing Authorization / X-Amz-* signing headers are replaced.
 * `now` is for tests.
 */
export async function signAwsV4(built: BuiltRequest, creds: AwsV4Creds, now?: Date): Promise<BuiltRequest> {
  const url = new URL(built.url);
  const { bytes, contentType } = await materializeBody(built);
  const headers: Record<string, string> = {};
  for (const [k, v] of built.headers) {
    if (SIGNED_OUT.has(k.toLowerCase())) continue;
    headers[k] = headers[k] !== undefined ? `${headers[k]},${v}` : v;
  }
  if (contentType && !Object.keys(headers).some((k) => k.toLowerCase() === 'content-type')) headers['Content-Type'] = contentType;
  if (now) headers['X-Amz-Date'] = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const opts: aws4.Request & { headers: Record<string, string> } = {
    host: url.host,
    path: url.pathname + url.search,
    method: built.method,
    headers,
    service: creds.service,
    region: creds.region,
    body: bytes ? Buffer.from(bytes) : undefined,
  };
  aws4.sign(opts, { accessKeyId: creds.accessKeyId, secretAccessKey: creds.secretAccessKey, sessionToken: creds.sessionToken || undefined });
  // fetch sets Host itself (same value: url.host); Content-Length likewise.
  const out: [string, string][] = Object.entries(opts.headers)
    .filter(([k]) => !/^(host|content-length)$/i.test(k))
    .map(([k, v]) => [k, String(v)]);
  return { ...built, headers: out, body: bytes };
}

export interface DigestChallenge {
  realm: string;
  nonce: string;
  opaque?: string;
  algorithm: string;
  qop?: string[];
  stale?: boolean;
}

/** Parse WWW-Authenticate values into challenges (RFC 9110 section 11.6.1). */
export function parseChallenges(values: string[]): { scheme: string; params: Record<string, string> }[] {
  const out: { scheme: string; params: Record<string, string> }[] = [];
  for (const value of values) {
    let i = 0;
    let cur: { scheme: string; params: Record<string, string> } | undefined;
    const ws = () => { while (i < value.length && /[\s,]/.test(value[i])) i++; };
    const token = () => { const st = i; while (i < value.length && /[^\s,=]/.test(value[i])) i++; return value.slice(st, i); };
    while (i < value.length) {
      ws();
      const t = token();
      if (!t) { i++; continue; }
      let j = i;
      while (j < value.length && value[j] === ' ') j++;
      if (value[j] === '=' && cur) {
        i = j + 1;
        while (i < value.length && value[i] === ' ') i++;
        let v = '';
        if (value[i] === '"') {
          i++;
          while (i < value.length && value[i] !== '"') { if (value[i] === '\\') i++; v += value[i] ?? ''; i++; }
          i++;
        } else v = token();
        cur.params[t.toLowerCase()] = v;
      } else if (value[j] === '=') {
        i = j + 1; token(); // token68 or stray param without a scheme
      } else {
        cur = { scheme: t.toLowerCase(), params: {} };
        out.push(cur);
      }
    }
  }
  return out;
}

const ALGS = ['SHA-256', 'SHA-256-sess', 'MD5', 'MD5-sess'];

/**
 * The strongest supported Digest challenge in the WWW-Authenticate headers,
 * or undefined (no Digest challenge, or only unsupported algorithms/qop).
 */
export function pickDigestChallenge(wwwAuthenticate: string[]): DigestChallenge | undefined {
  const cands: DigestChallenge[] = [];
  for (const c of parseChallenges(wwwAuthenticate)) {
    if (c.scheme !== 'digest' || c.params.nonce === undefined) continue;
    const alg = ALGS.find((a) => a.toLowerCase() === (c.params.algorithm ?? 'MD5').toLowerCase());
    if (!alg) continue;
    const qop = c.params.qop?.split(',').map((q) => q.trim().toLowerCase()).filter(Boolean);
    // Only qop=auth (or none, RFC 2069) is supported; auth-int would need the body hash in every hop.
    if (qop && qop.length && !qop.includes('auth')) continue;
    cands.push({ realm: c.params.realm ?? '', nonce: c.params.nonce, opaque: c.params.opaque, algorithm: alg, qop, stale: c.params.stale?.toLowerCase() === 'true' });
  }
  cands.sort((a, b) => ALGS.indexOf(a.algorithm) - ALGS.indexOf(b.algorithm));
  return cands[0];
}

const quote = (s: string) => `"${s.replace(/(["\\])/g, '\\$1')}"`;

/** Authorization header value for a Digest challenge (qop=auth or legacy). `cnonce` for tests. */
export function digestAuthorization(ch: DigestChallenge, username: string, password: string, method: string, uri: string, nc = 1, cnonce?: string): string {
  const h = (s: string) => createHash(ch.algorithm.startsWith('SHA-256') ? 'sha256' : 'md5').update(s, 'utf8').digest('hex');
  const cn = cnonce ?? randomBytes(16).toString('hex');
  let ha1 = h(`${username}:${ch.realm}:${password}`);
  if (ch.algorithm.endsWith('-sess')) ha1 = h(`${ha1}:${ch.nonce}:${cn}`);
  const ha2 = h(`${method}:${uri}`);
  const ncs = nc.toString(16).padStart(8, '0');
  const useQop = !!ch.qop?.length;
  const response = useQop ? h(`${ha1}:${ch.nonce}:${ncs}:${cn}:auth:${ha2}`) : h(`${ha1}:${ch.nonce}:${ha2}`);
  const parts = [`username=${quote(username)}`, `realm=${quote(ch.realm)}`, `nonce=${quote(ch.nonce)}`, `uri=${quote(uri)}`, `algorithm=${ch.algorithm}`, `response=${quote(response)}`];
  if (useQop) parts.push('qop=auth', `nc=${ncs}`, `cnonce=${quote(cn)}`);
  if (ch.opaque !== undefined) parts.push(`opaque=${quote(ch.opaque)}`);
  return `Digest ${parts.join(', ')}`;
}

/** Request-URI for Digest: path + query of the URL. */
export function digestUri(url: string): string {
  const u = new URL(url);
  return (u.pathname || '/') + u.search;
}
