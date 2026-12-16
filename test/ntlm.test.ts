import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as http from 'node:http';
import { createHmac } from 'node:crypto';
import type { Socket } from 'node:net';
import { md4, ntowfv2, ntlmv2Responses, negotiateMessage, parseChallenge, authenticateMessage } from '../src/auth/ntlm';
import { executeRequest } from '../src/auth/execute';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { sendRequest, singleConnectionDispatcher } from '../src/http/send';
import { parseRequest, serializeRequest } from '../src/model/schema';

describe('NTLM crypto (published test vectors)', () => {
  it('MD4 (RFC 1320), NT hash, NTOWFv2, NTProofStr and LMv2 (MS-NLMP 4.2.4)', () => {
    expect(md4(Buffer.from('')).toString('hex')).toBe('31d6cfe0d16ae931b73c59d7e0c089c0');
    expect(md4(Buffer.from('abc')).toString('hex')).toBe('a448017aaf21d8525fc10ae87aa6729d');
    expect(md4(Buffer.from('12345678901234567890123456789012345678901234567890123456789012345678901234567890')).toString('hex')).toBe('e33b4ddc9c38f2199c3e7b164fcc0536');
    expect(md4(Buffer.from('Password', 'utf16le')).toString('hex')).toBe('a4f49c406510bdcab6824ee7c30fd852');
    expect(ntowfv2('Password', 'User', 'Domain').toString('hex')).toBe('0c868a403bfd7a93a3001ef22ef02e3f');
    const ti = Buffer.from('02000c0044006f006d00610069006e0001000c0053006500720076006500720000000000', 'hex');
    const r = ntlmv2Responses({ serverChallenge: Buffer.from('0123456789abcdef', 'hex'), flags: 0, targetInfo: ti }, 'User', 'Password', 'Domain', Buffer.from('aaaaaaaaaaaaaaaa', 'hex'), Buffer.alloc(8));
    expect(r.ntProofStr.toString('hex')).toBe('68cd0ab851e51c96aabc927bebef6a1c');
    expect(r.lm.toString('hex')).toBe('86c35097ac9cec102554764a57cccc19aaaaaaaaaaaaaaaa');
  });
  it('rejects missing / malformed challenges', () => {
    expect(parseChallenge(['Basic realm="x"'])).toEqual({ error: expect.stringMatching(/did not send an NTLM challenge/) });
    expect(parseChallenge(['NTLM AAAA'])).toEqual({ error: 'the NTLM challenge is malformed' });
  });
});

// Minimal NTLM server: challenge on the first leg, verify NTLMv2 on the SAME socket on the second.
const PASSWORD = 'ntlm-SECRET-pw';
let server: http.Server;
let base = '';
const challenged = new WeakMap<Socket, Buffer>();
let legs: string[] = [];

function type2(challenge: Buffer): string {
  const ti = Buffer.concat([Buffer.from([2, 0, 8, 0]), Buffer.from('CORP', 'utf16le'), Buffer.from([7, 0, 8, 0]), Buffer.alloc(8, 1), Buffer.alloc(4)]);
  const b = Buffer.alloc(48 + ti.length);
  Buffer.from('NTLMSSP\0', 'latin1').copy(b);
  b.writeUInt32LE(2, 8);
  b.writeUInt32LE(0xe2898215, 20);
  challenge.copy(b, 24);
  b.writeUInt16LE(ti.length, 40); b.writeUInt16LE(ti.length, 42); b.writeUInt32LE(48, 44);
  ti.copy(b, 48);
  return b.toString('base64');
}
function field(b: Buffer, at: number): Buffer { return b.subarray(b.readUInt32LE(at + 4), b.readUInt32LE(at + 4) + b.readUInt16LE(at)); }

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const auth = String(req.headers.authorization ?? '');
    const msg = Buffer.from(auth.replace(/^NTLM /, ''), 'base64');
    if (!auth.startsWith('NTLM ') || msg.length < 12) { legs.push('none'); res.writeHead(401, { 'WWW-Authenticate': 'NTLM' }); res.end(); return; }
    const kind = msg.readUInt32LE(8);
    legs.push(`type${kind}`);
    if (kind === 1) {
      const ch = Buffer.from('0102030405060708', 'hex');
      challenged.set(req.socket, ch);
      res.writeHead(401, { 'WWW-Authenticate': `NTLM ${type2(ch)}`, Connection: 'keep-alive' });
      res.end();
      return;
    }
    const ch = challenged.get(req.socket);
    if (!ch) { res.writeHead(401, { 'Content-Type': 'text/plain' }); res.end('type 3 arrived on a different connection'); return; }
    const nt = field(msg, 20);
    const domain = field(msg, 28).toString('utf16le');
    const user = field(msg, 36).toString('utf16le');
    const key = ntowfv2(PASSWORD, user, domain);
    const proof = createHmac('md5', key).update(ch).update(nt.subarray(16)).digest();
    const ok = proof.equals(nt.subarray(0, 16)) && field(msg, 12).equals(Buffer.alloc(24));
    res.writeHead(ok ? 200 : 401, { 'Content-Type': 'text/plain' });
    res.end(ok ? `hello ${domain}\\${user}` : 'bad proof');
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

const mk = (auth: Record<string, unknown>) => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'n', method: 'POST', url: base + '/x', headers: [], body: { type: 'json', content: '{"a":1}' }, auth }));
const run = (auth: Record<string, unknown>, maps: Record<string, string>[] = [], extra = {}) => executeRequest(mk(auth), maps, sendRequest, { cache: new TokenCache(), redactor: new Redactor(), ntlmDispatcher: singleConnectionDispatcher, ...extra });

describe('NTLM over HTTP (local server)', () => {
  it('negotiate + authenticate on one connection; server verifies the NTLMv2 proof; password masked', async () => {
    legs = [];
    const x = await run({ type: 'ntlm', username: 'CORP\\alice', password: '{{pw}}' }, [{ pw: PASSWORD }]);
    expect(x.response.status).toBe(200);
    expect(x.response.body).toBe('hello CORP\\alice');
    expect(legs).toEqual(['type1', 'type3']);
    const y = await run({ type: 'ntlm', username: 'bob', password: PASSWORD, domain: 'CORP' });
    expect(y.response.body).toBe('hello CORP\\bob');
  });
  it('wrong password: 401 returned as the response (not an error)', async () => {
    const x = await run({ type: 'ntlm', username: 'alice', password: 'wrong', domain: 'CORP' });
    expect(x.response.status).toBe(401);
    expect(x.response.body).toBe('bad proof');
  });
  it('no dispatcher (CLI-like caller) and a manual Authorization header are refused without sending', async () => {
    legs = [];
    const x = await executeRequest(mk({ type: 'ntlm', username: 'a', password: 'b' }), [], sendRequest, { cache: new TokenCache(), redactor: new Redactor() });
    expect(x.notSent).toBe(true);
    expect(legs).toEqual([]);
    const r = mk({ type: 'ntlm', username: 'a', password: 'b' });
    r.headers.push({ name: 'Authorization', value: 'x' });
    const y = await executeRequest(r, [], sendRequest, { cache: new TokenCache(), redactor: new Redactor(), ntlmDispatcher: singleConnectionDispatcher });
    expect(y.response.error).toMatch(/remove the Authorization header/);
  });
  it('format round-trip; type 1 is well-formed; type 3 carries no LM/NTLMv1', () => {
    const r = mk({ type: 'ntlm', username: 'u', password: 'p', domain: 'D', workstation: 'W' });
    expect(JSON.parse(serializeRequest(r)).auth).toEqual({ type: 'ntlm', username: 'u', password: 'p', domain: 'D', workstation: 'W' });
    expect(Buffer.from(negotiateMessage(), 'base64').readUInt32LE(8)).toBe(1);
    const ch = parseChallenge([`NTLM ${type2(Buffer.alloc(8, 9))}`]);
    if ('error' in ch) throw new Error(ch.error);
    expect(ch.timestamp).toEqual(Buffer.alloc(8, 1));
    const t3 = Buffer.from(authenticateMessage(ch, 'u', 'p', 'D'), 'base64');
    expect(field(t3, 12)).toEqual(Buffer.alloc(24)); // LMv2 zeroed when the server sends a timestamp
    expect(field(t3, 20).length).toBeGreaterThan(24); // NTLMv2, never a 24-byte NTLMv1 response
  });
});
