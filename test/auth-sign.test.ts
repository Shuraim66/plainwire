import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import type { TLSSocket } from 'node:tls';
import { digestAuthorization, pickDigestChallenge, signAwsV4, parseChallenges } from '../src/auth/sign';
import { executeRequest } from '../src/auth/execute';
import { sendRequest } from '../src/http/send';
import { makeFileReader, clientCertPaths, uploadPaths } from '../src/http/files';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { newRequest, parseRequest, serializeRequest, ApiRequest } from '../src/model/schema';
import { toCurl } from '../src/curl';
import { prepareStream } from '../src/stream/prepare';
import { toSnippet } from '../src/snippets';
import { importPostmanCollection } from '../src/importers/postman';
import { scrubRequest } from '../src/importers/writer';

const servers: { close: () => void }[] = [];
afterAll(() => servers.forEach((s) => s.close()));
const listen = (s: http.Server | https.Server, scheme: string) =>
  new Promise<string>((r) => s.listen(0, '127.0.0.1', () => { servers.push(s); r(`${scheme}://127.0.0.1:${(s.address() as AddressInfo).port}`); }));
const opts = () => ({ cache: new TokenCache(), redactor: new Redactor() });

describe('AWS Signature v4', () => {
  it('matches the AWS SigV4 test suite "get-vanilla" vector', async () => {
    const out = await signAwsV4({ method: 'GET', url: 'https://example.amazonaws.com/', headers: [], missingVars: [] },
      { accessKeyId: 'AKIDEXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY', region: 'us-east-1', service: 'service' }, new Date('2015-08-30T12:36:00Z'));
    const auth = out.headers.find(([k]) => k.toLowerCase() === 'authorization')?.[1];
    expect(auth).toBe('AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31');
    expect(out.headers.some(([k]) => k.toLowerCase() === 'host')).toBe(false);
  });

  it('signs the exact bytes sent (multipart body, s3 payload hash), session token, secrets masked', async () => {
    let got: { headers: http.IncomingHttpHeaders; body: Buffer } | undefined;
    const base = await listen(http.createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c)).on('end', () => { got = { headers: req.headers, body: Buffer.concat(chunks) }; res.end('echo AWS_SECRET_xyz'); });
    }), 'http');
    const r = newRequest('s3', 'POST', `${base}/bucket/key?x=1`);
    r.body = { type: 'form-data', form: [{ name: 'a', value: 'b' }] };
    r.auth = { type: 'awsv4', accessKeyId: '{{AK}}', secretAccessKey: '{{SK}}', sessionToken: '{{ST}}', region: 'eu-west-1', service: 's3' };
    const o = opts();
    const x = await executeRequest(r, [{ AK: 'AKIDTEST', SK: 'AWS_SECRET_xyz', ST: 'SESSION_tok_1' }], sendRequest, o);
    expect(x.response.status).toBe(200);
    expect(got!.headers.authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIDTEST\/\d{8}\/eu-west-1\/s3\/aws4_request, SignedHeaders=[^,]*content-type;host;x-amz-content-sha256;x-amz-date;x-amz-security-token/);
    expect(got!.headers['x-amz-content-sha256']).toBe(createHash('sha256').update(got!.body).digest('hex'));
    expect(String(got!.headers['content-type'])).toMatch(/^multipart\/form-data; boundary=/);
    expect(got!.headers['x-amz-security-token']).toBe('SESSION_tok_1');
    expect(JSON.stringify(x)).not.toContain('AWS_SECRET_xyz');
    expect(x.response.body).toBe('echo <masked>');
  });

  it('blocks on unresolved or empty fields (nothing sent)', async () => {
    let hits = 0;
    const send = async () => { hits++; throw new Error('no'); };
    const r = newRequest('a', 'GET', 'https://h.test/');
    r.auth = { type: 'awsv4', accessKeyId: '{{AK}}', secretAccessKey: 's', region: 'r', service: 's' };
    const x = await executeRequest(r, [], send as never, opts());
    expect(x.notSent).toBe(true);
    expect(x.missingVars).toEqual(['AK']);
    r.auth.accessKeyId = 'A'; r.auth.region = '';
    const y = await executeRequest(r, [], send as never, opts());
    expect(y.response.error).toMatch(/region/);
    expect(hits).toBe(0);
  });
});

describe('Digest', () => {
  // RFC 7616 section 3.9.1 examples.
  const ch = { realm: 'http-auth@example.org', nonce: '7ypf/xlj9XXwfDPEoM4URrv/xwf94BcCAzFZH4GiTo0v', opaque: 'FQhe/qaU925kfnzjCev0ciny7QMkPqMAFRtzCUYo5tdS', qop: ['auth'] };
  const cnonce = 'f2/wE4q74E6zIJEtWaHKaf5wv/H5QzzpXusqGemxURZJ';
  it('matches the RFC 7616 MD5 and SHA-256 examples', () => {
    const md5 = digestAuthorization({ ...ch, algorithm: 'MD5' }, 'Mufasa', 'Circle of Life', 'GET', '/dir/index.html', 1, cnonce);
    expect(md5).toContain('response="8ca523f5e9506fed4657c9700eebdbec"');
    const sha = digestAuthorization({ ...ch, algorithm: 'SHA-256' }, 'Mufasa', 'Circle of Life', 'GET', '/dir/index.html', 1, cnonce);
    expect(sha).toContain('response="753927fa0e85d155564e2e272a28d1802ca10daf4496794697cf8db5856cb6c1"');
    expect(sha).toContain('qop=auth, nc=00000001');
    expect(sha).toContain(`opaque="${ch.opaque}"`);
    expect(sha).not.toContain('Circle of Life');
  });

  it('parses challenges and picks the strongest supported one', () => {
    const h = ['Digest realm="r", qop="auth, auth-int", algorithm=MD5, nonce="n1", opaque="o"', 'Digest realm="r", qop="auth", algorithm=SHA-256, nonce="n2", Basic realm="b"'];
    expect(parseChallenges(h).map((c) => c.scheme)).toEqual(['digest', 'digest', 'basic']);
    expect(pickDigestChallenge(h)).toMatchObject({ algorithm: 'SHA-256', nonce: 'n2', qop: ['auth'] });
    expect(pickDigestChallenge(['Digest realm="r", qop="auth-int", nonce="n"'])).toBeUndefined();
    expect(pickDigestChallenge(['Digest realm="r", algorithm=SHA-512-256, nonce="n"'])).toBeUndefined();
    expect(pickDigestChallenge(['Basic realm="x"', 'Bearer abc=='])).toBeUndefined();
    expect(pickDigestChallenge(['Digest realm="a \\"q\\" b", nonce="n"'])).toMatchObject({ realm: 'a "q" b', algorithm: 'MD5' });
  });

  it('end to end: 401 challenge, one retry, verified independently by the server; password masked', async () => {
    const md5 = (s: string) => createHash('md5').update(s).digest('hex');
    let calls = 0;
    const base = await listen(http.createServer((req, res) => {
      calls++;
      const a = req.headers.authorization;
      if (!a) { res.writeHead(401, { 'www-authenticate': 'Digest realm="t", qop="auth", nonce="abc123", opaque="op"' }); res.end('need auth'); return; }
      const p = Object.fromEntries([...a.matchAll(/(\w+)=(?:"([^"]*)"|([^,\s]*))/g)].map((m) => [m[1], m[2] ?? m[3]]));
      const ha1 = md5('u:t:pw-SECRET-9'); const ha2 = md5(`${req.method}:${p.uri}`);
      const ok = p.uri === '/p?q=1' && p.response === md5(`${ha1}:abc123:${p.nc}:${p.cnonce}:auth:${ha2}`) && p.opaque === 'op';
      res.writeHead(ok ? 200 : 403); res.end(ok ? 'welcome pw-SECRET-9' : 'bad');
    }), 'http');
    const r = newRequest('d', 'POST', `${base}/p?q=1`);
    r.body = { type: 'json', content: '{"a":1}' };
    r.auth = { type: 'digest', username: 'u', password: '{{PW}}' };
    const x = await executeRequest(r, [{ PW: 'pw-SECRET-9' }], sendRequest, opts());
    expect(x.response.status).toBe(200);
    expect(calls).toBe(2);
    expect(JSON.stringify(x)).not.toContain('pw-SECRET-9');
  });

  it('no challenge or a user Authorization header: no retry', async () => {
    let calls = 0;
    const base = await listen(http.createServer((_req, res) => { calls++; res.writeHead(401, { 'www-authenticate': 'Basic realm="x"' }); res.end(); }), 'http');
    const r = newRequest('d', 'GET', base);
    r.auth = { type: 'digest', username: 'u', password: 'p' };
    expect((await executeRequest(r, [], sendRequest, opts())).response.status).toBe(401);
    expect(calls).toBe(1);
  });
});

describe('client certificates (mTLS)', () => {
  let dir: string;
  let base: string;
  const ws = () => path.join(dir, 'ws');
  beforeAll(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-mtls-'));
    fs.mkdirSync(path.join(dir, 'ws', 'certs'), { recursive: true });
    const o = (...a: string[]) => execFileSync('openssl', a, { cwd: dir, stdio: 'pipe' });
    o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=Test CA');
    fs.writeFileSync(path.join(dir, 'san.ext'), 'subjectAltName=IP:127.0.0.1\n');
    o('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=127.0.0.1');
    o('x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '2', '-extfile', 'san.ext');
    o('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ws/certs/client.key', '-out', 'client.csr', '-subj', '/CN=plainwire-client');
    o('x509', '-req', '-in', 'client.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'ws/certs/client.crt', '-days', '2');
    o('pkcs12', '-export', '-in', 'ws/certs/client.crt', '-inkey', 'ws/certs/client.key', '-out', 'ws/certs/client.p12', '-passout', 'pass:p12-PASS-7');
    o('pkey', '-in', 'ws/certs/client.key', '-aes256', '-out', 'ws/certs/client-enc.key', '-passout', 'pass:key-PASS-3');
    fs.copyFileSync(path.join(dir, 'ca.crt'), path.join(dir, 'ws', 'certs', 'ca.crt'));
    fs.copyFileSync(path.join(dir, 'ca.crt'), path.join(dir, 'outside-ca.crt'));
    const srv = https.createServer({ key: fs.readFileSync(path.join(dir, 'server.key')), cert: fs.readFileSync(path.join(dir, 'server.crt')), ca: fs.readFileSync(path.join(dir, 'ca.crt')), requestCert: true, rejectUnauthorized: true },
      (req, res) => { const c = (req.socket as TLSSocket).getPeerCertificate(); res.end(`hello ${c.subject?.CN}`); });
    base = await listen(srv, 'https');
  }, 30000);
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

  const req = (cc: ApiRequest['settings']) => { const r = newRequest('m', 'GET', base); r.settings = cc; return r; };

  it('PEM cert + key with an extra CA: handshake succeeds with verification ON', async () => {
    const x = await executeRequest(req({ clientCert: { cert: 'certs/client.crt', key: 'certs/client.key', ca: 'certs/ca.crt' } }), [], sendRequest, { ...opts(), readFile: makeFileReader(ws()) });
    expect(x.response.error).toBeUndefined();
    expect(x.response.body).toBe('hello plainwire-client');
    expect(x.tlsWarning).toBeUndefined();
  });

  it('PFX with passphrase from a variable, and an encrypted PEM key; passphrases masked', async () => {
    const p = await executeRequest(req({ clientCert: { pfx: 'certs/client.p12', passphrase: '{{P12}}', ca: 'certs/ca.crt' } }), [{ P12: 'p12-PASS-7' }], sendRequest, { ...opts(), readFile: makeFileReader(ws()) });
    expect(p.response.body).toBe('hello plainwire-client');
    const e = await executeRequest(req({ clientCert: { cert: 'certs/client.crt', key: 'certs/client-enc.key', passphrase: 'key-PASS-3', ca: 'certs/ca.crt' } }), [], sendRequest, { ...opts(), readFile: makeFileReader(ws()) });
    expect(e.response.body).toBe('hello plainwire-client');
    const bad = await executeRequest(req({ clientCert: { cert: 'certs/client.crt', key: 'certs/client-enc.key', passphrase: 'wrong-PASS', ca: 'certs/ca.crt' } }), [], sendRequest, { ...opts(), readFile: makeFileReader(ws()) });
    expect(bad.response.status).toBe(0);
    expect(JSON.stringify([p, e, bad])).not.toMatch(/p12-PASS-7|key-PASS-3|wrong-PASS/);
  });

  it('without a client cert the server refuses; without the extra CA verification fails (stays on)', async () => {
    const none = await executeRequest(req({ clientCert: { ca: 'certs/ca.crt' } }), [], sendRequest, { ...opts(), readFile: makeFileReader(ws()) });
    expect(none.response.status).toBe(0);
    const noCa = await executeRequest(req({ clientCert: { cert: 'certs/client.crt', key: 'certs/client.key' } }), [], sendRequest, { ...opts(), readFile: makeFileReader(ws()) });
    expect(noCa.response.error).toMatch(/TLS\/certificate check failed/);
  });

  it('files outside the workspace are refused unless allowed; no reader = not sent; bad combos not sent', async () => {
    const r = req({ clientCert: { cert: 'certs/client.crt', key: 'certs/client.key', ca: '../outside-ca.crt' } });
    const x = await executeRequest(r, [], sendRequest, { ...opts(), readFile: makeFileReader(ws()) });
    expect(x.notSent).toBe(true);
    expect(x.response.error).toMatch(/outside the workspace/);
    const ok = await executeRequest(r, [], sendRequest, { ...opts(), readFile: makeFileReader(ws(), () => true) });
    expect(ok.response.body).toBe('hello plainwire-client');
    expect((await executeRequest(r, [], sendRequest, opts())).notSent).toBe(true);
    const half = await executeRequest(req({ clientCert: { cert: 'certs/client.crt' } }), [], sendRequest, { ...opts(), readFile: makeFileReader(ws()) });
    expect(half.response.error).toMatch(/cert and key must both be set/);
    expect(clientCertPaths(r, [])).toEqual(['certs/client.crt', 'certs/client.key', '../outside-ca.crt']);
    expect(uploadPaths(r, [])).toEqual([]);
  });
});

describe('format, export, streams, import', () => {
  it('round-trips awsv4, digest and clientCert; half-typed clientCert still loads', () => {
    const r = newRequest('a', 'GET', 'https://h.test/');
    r.auth = { type: 'awsv4', accessKeyId: '{{AK}}', secretAccessKey: '{{SK}}', region: 'us-east-1', service: 'execute-api' };
    r.settings = { clientCert: { cert: 'c.crt' } };
    const text = serializeRequest(r);
    expect(JSON.parse(text).auth).toEqual({ type: 'awsv4', accessKeyId: '{{AK}}', secretAccessKey: '{{SK}}', region: 'us-east-1', service: 'execute-api' });
    expect(parseRequest(text)).toEqual(r);
    r.auth = { type: 'digest', username: 'u', password: '{{P}}' };
    expect(parseRequest(serializeRequest(r)).auth).toEqual(r.auth);
    expect(() => parseRequest(JSON.stringify({ ...JSON.parse(text), settings: { clientCert: { cert: 5 } } }))).toThrow(/clientCert.cert/);
  });

  it('cURL export uses --digest, --aws-sigv4 and --cert/--key/--cacert; snippets say what is missing', () => {
    const r = newRequest('a', 'GET', 'https://h.test/');
    r.auth = { type: 'awsv4', accessKeyId: '{{AK}}', secretAccessKey: '{{SK}}', sessionToken: '{{ST}}', region: 'us-east-1', service: 's3' };
    r.settings = { clientCert: { cert: 'certs/c.crt', key: 'certs/c.key', ca: 'certs/ca.crt' } };
    const c = toCurl(r);
    expect(c).toContain("--aws-sigv4 'aws:amz:us-east-1:s3' -u '{{AK}}:{{SK}}' -H 'X-Amz-Security-Token: {{ST}}'");
    expect(c).toContain("--cert 'certs/c.crt' --key 'certs/c.key' --cacert 'certs/ca.crt'");
    r.auth = { type: 'digest', username: 'u', password: '{{P}}' };
    r.settings = { clientCert: { pfx: 'c.p12', passphrase: '{{PP}}' } };
    expect(toCurl(r)).toContain("--digest -u 'u:{{P}}'");
    expect(toCurl(r)).toContain("--cert-type P12 --cert 'c.p12:{{PP}}'");
    expect(toSnippet(r, 'python')).toContain('Not included: Digest auth, the client certificate (mTLS)');
  });

  it('streaming requests refuse these instead of silently connecting without them', async () => {
    const r = newRequest('w', 'GET', 'wss://h.test/');
    r.protocol = 'websocket';
    r.auth = { type: 'digest', username: 'u', password: 'p' };
    const o = { timeoutMs: 1000, redactor: new Redactor(), cache: new TokenCache(), send: sendRequest };
    expect(await prepareStream(r, [], o)).toMatchObject({ ok: false, error: expect.stringMatching(/Digest auth is not supported for WebSocket/) });
    r.auth = { type: 'none' };
    r.settings = { clientCert: { pfx: 'a.p12' } };
    expect(await prepareStream(r, [], o)).toMatchObject({ ok: false, error: expect.stringMatching(/Client certificates/) });
  });

  it('Postman awsv4 and digest import; literal secrets moved to .env', () => {
    const col = { info: { name: 'c', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [
      { name: 'aws', request: { method: 'GET', url: 'https://h.test/a', auth: { type: 'awsv4', awsv4: [{ key: 'accessKey', value: 'AKID' }, { key: 'secretKey', value: 'SK-LITERAL' }, { key: 'region', value: 'us-east-1' }, { key: 'service', value: 'execute-api' }, { key: 'sessionToken', value: 'ST-LITERAL' }] } } },
      { name: 'dig', request: { method: 'GET', url: 'https://h.test/b', auth: { type: 'digest', digest: [{ key: 'username', value: 'u' }, { key: 'password', value: 'PW-LITERAL' }] } } },
    ] };
    const res = importPostmanCollection(col);
    const [aws, dig] = res.collections[0].requests;
    expect(aws.auth).toEqual({ type: 'awsv4', accessKeyId: 'AKID', secretAccessKey: 'SK-LITERAL', sessionToken: 'ST-LITERAL', region: 'us-east-1', service: 'execute-api' });
    expect(dig.auth).toEqual({ type: 'digest', username: 'u', password: 'PW-LITERAL' });
    expect(res.warnings.join('\n')).not.toMatch(/not supported/);
    const vars: Record<string, string> = {};
    const sink = { stash: (k: string, v: string) => { vars[k] = v; return `{{${k}}}`; } };
    scrubRequest(aws, sink as never);
    scrubRequest(dig, sink as never);
    expect(JSON.stringify([aws, dig])).not.toMatch(/SK-LITERAL|ST-LITERAL|PW-LITERAL/);
  });
});
