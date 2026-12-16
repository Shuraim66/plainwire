/**
 * NTLM (NTLMv2 only) for HTTP: Negotiate (type 1) -> Challenge (type 2) ->
 * Authenticate (type 3), MS-NLMP. LM and NTLMv1 responses are never sent.
 *
 * MD4 is implemented here because OpenSSL 3 (Node) disables it; it is only
 * used to derive the NT hash, as the protocol requires. HMAC-MD5 comes from
 * node:crypto. No dependency.
 *
 * NTLM authenticates a TCP connection, not a request: the caller must send
 * type 1 and type 3 on the same keep-alive connection (see executeRequest).
 */
import { createHmac, randomBytes } from 'node:crypto';

// ------------------------------------------------------------------ MD4 (RFC 1320)
export function md4(input: Buffer): Buffer {
  const len = input.length;
  const padLen = ((len + 8) >> 6) + 1 << 6;
  const m = Buffer.alloc(padLen);
  input.copy(m);
  m[len] = 0x80;
  m.writeUInt32LE((len * 8) >>> 0, padLen - 8);
  m.writeUInt32LE(Math.floor((len * 8) / 0x100000000) >>> 0, padLen - 4);
  let a = 0x67452301, b = 0xefcdab89, c = 0x98badcfe, d = 0x10325476;
  const rotl = (x: number, s: number) => (x << s) | (x >>> (32 - s));
  const F = (x: number, y: number, z: number) => (x & y) | (~x & z);
  const G = (x: number, y: number, z: number) => (x & y) | (x & z) | (y & z);
  const H = (x: number, y: number, z: number) => x ^ y ^ z;
  const X = new Array<number>(16);
  for (let off = 0; off < padLen; off += 64) {
    for (let i = 0; i < 16; i++) X[i] = m.readUInt32LE(off + i * 4);
    const [aa, bb, cc, dd] = [a, b, c, d];
    const r1 = (p: number, q: number, r: number, s: number, k: number, sh: number) => rotl((p + F(q, r, s) + X[k]) | 0, sh);
    for (const i of [0, 4, 8, 12]) {
      a = r1(a, b, c, d, i, 3); d = r1(d, a, b, c, i + 1, 7); c = r1(c, d, a, b, i + 2, 11); b = r1(b, c, d, a, i + 3, 19);
    }
    const r2 = (p: number, q: number, r: number, s: number, k: number, sh: number) => rotl((p + G(q, r, s) + X[k] + 0x5a827999) | 0, sh);
    for (const i of [0, 1, 2, 3]) {
      a = r2(a, b, c, d, i, 3); d = r2(d, a, b, c, i + 4, 5); c = r2(c, d, a, b, i + 8, 9); b = r2(b, c, d, a, i + 12, 13);
    }
    const r3 = (p: number, q: number, r: number, s: number, k: number, sh: number) => rotl((p + H(q, r, s) + X[k] + 0x6ed9eba1) | 0, sh);
    for (const i of [0, 2, 1, 3]) {
      a = r3(a, b, c, d, i, 3); d = r3(d, a, b, c, i + 8, 9); c = r3(c, d, a, b, i + 4, 11); b = r3(b, c, d, a, i + 12, 15);
    }
    a = (a + aa) | 0; b = (b + bb) | 0; c = (c + cc) | 0; d = (d + dd) | 0;
  }
  const out = Buffer.alloc(16);
  out.writeInt32LE(a, 0); out.writeInt32LE(b, 4); out.writeInt32LE(c, 8); out.writeInt32LE(d, 12);
  return out;
}

const utf16 = (s: string) => Buffer.from(s, 'utf16le');
const hmac = (key: Buffer, ...data: Buffer[]) => { const h = createHmac('md5', key); for (const d of data) h.update(d); return h.digest(); };

/** NTOWFv2 = HMAC-MD5(MD4(UTF-16LE(password)), UTF-16LE(UPPER(user) + domain)). */
export function ntowfv2(password: string, user: string, domain: string): Buffer {
  return hmac(md4(utf16(password)), utf16(user.toUpperCase() + domain));
}

// Negotiate flags used: UNICODE | REQUEST_TARGET | NTLM | ALWAYS_SIGN | EXTENDED_SESSIONSECURITY | TARGET_INFO | 128 | 56
const NEGOTIATE_FLAGS = 0x00000001 | 0x00000004 | 0x00000200 | 0x00008000 | 0x00080000 | 0x00800000 | 0x20000000 | 0x80000000;
const SIG = Buffer.from('NTLMSSP\0', 'latin1');

/** Type 1 message (no domain / workstation sent), base64. */
export function negotiateMessage(): string {
  const b = Buffer.alloc(32);
  SIG.copy(b, 0);
  b.writeUInt32LE(1, 8);
  b.writeUInt32LE(NEGOTIATE_FLAGS >>> 0, 12);
  // Domain and workstation security buffers: empty, offset 32.
  b.writeUInt32LE(32, 20);
  b.writeUInt32LE(32, 28);
  return b.toString('base64');
}

export interface Challenge { serverChallenge: Buffer; flags: number; targetInfo: Buffer; timestamp?: Buffer }

/** Parse "NTLM <base64>" from a WWW-Authenticate header value list. */
export function parseChallenge(headerValues: string[]): Challenge | { error: string } {
  const v = headerValues.flatMap((h) => h.split(/,\s*(?=NTLM\b|Negotiate\b|Basic\b|Digest\b|Bearer\b)/i)).map((h) => h.trim()).find((h) => /^NTLM\s+\S+/i.test(h));
  if (!v) return { error: 'the server did not send an NTLM challenge (WWW-Authenticate: NTLM ...)' };
  const b = Buffer.from(v.replace(/^NTLM\s+/i, ''), 'base64');
  if (b.length < 32 || !b.subarray(0, 8).equals(SIG) || b.readUInt32LE(8) !== 2) return { error: 'the NTLM challenge is malformed' };
  const flags = b.readUInt32LE(20);
  const serverChallenge = b.subarray(24, 32);
  let targetInfo = Buffer.alloc(0);
  if (b.length >= 48) {
    const tl = b.readUInt16LE(40);
    const to = b.readUInt32LE(44);
    if (to + tl <= b.length) targetInfo = b.subarray(to, to + tl);
  }
  // MsvAvTimestamp (AvId 7) if present: used as the response time (MS-NLMP 3.1.5.1.2).
  let timestamp: Buffer | undefined;
  for (let i = 0; i + 4 <= targetInfo.length;) {
    const id = targetInfo.readUInt16LE(i);
    const ln = targetInfo.readUInt16LE(i + 2);
    if (id === 0) break;
    if (id === 7 && ln === 8) timestamp = targetInfo.subarray(i + 4, i + 12);
    i += 4 + ln;
  }
  return { serverChallenge, flags, targetInfo, timestamp };
}

/** Windows FILETIME (100 ns since 1601) for now, little-endian. */
function filetime(ms = Date.now()): Buffer {
  const t = (BigInt(ms) + 11644473600000n) * 10000n;
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(t);
  return b;
}

/** NTLMv2 response (NTProofStr + blob) and the LMv2 response. */
export function ntlmv2Responses(c: Challenge, user: string, password: string, domain: string, clientChallenge = randomBytes(8), time = c.timestamp ?? filetime()): { nt: Buffer; lm: Buffer; ntProofStr: Buffer } {
  const key = ntowfv2(password, user, domain);
  const temp = Buffer.concat([Buffer.from([1, 1, 0, 0, 0, 0, 0, 0]), time, clientChallenge, Buffer.alloc(4), c.targetInfo, Buffer.alloc(4)]);
  const ntProofStr = hmac(key, c.serverChallenge, temp);
  // With MsvAvTimestamp the LMv2 response must be zeros (MS-NLMP 3.1.5.1.2).
  const lm = c.timestamp ? Buffer.alloc(24) : Buffer.concat([hmac(key, c.serverChallenge, clientChallenge), clientChallenge]);
  return { nt: Buffer.concat([ntProofStr, temp]), lm, ntProofStr };
}

/** Type 3 message, base64. `user` may be "DOMAIN\\user" or "user@domain" when `domain` is empty. */
export function authenticateMessage(c: Challenge, userIn: string, password: string, domainIn = '', workstation = ''): string {
  let user = userIn;
  let domain = domainIn;
  if (!domain) {
    const bs = /^([^\\]+)\\(.+)$/.exec(userIn);
    if (bs) { domain = bs[1]; user = bs[2]; }
  }
  const { nt, lm } = ntlmv2Responses(c, user, password, domain);
  const fields = [lm, nt, utf16(domain), utf16(user), utf16(workstation), Buffer.alloc(0)];
  const head = 64;
  const b = Buffer.alloc(head + fields.reduce((n, f) => n + f.length, 0));
  SIG.copy(b, 0);
  b.writeUInt32LE(3, 8);
  let off = head;
  fields.forEach((f, i) => {
    const at = 12 + i * 8;
    b.writeUInt16LE(f.length, at);
    b.writeUInt16LE(f.length, at + 2);
    b.writeUInt32LE(off, at + 4);
    f.copy(b, off);
    off += f.length;
  });
  b.writeUInt32LE((c.flags & NEGOTIATE_FLAGS) >>> 0 || NEGOTIATE_FLAGS >>> 0, 60);
  return b.toString('base64');
}
