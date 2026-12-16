// Outbound proxy (docs/PROXY.md): HTTP CONNECT, HTTPS target through the
// tunnel, SOCKS5h with auth, env variables, bypass, fail-closed on a bad proxy
// URL, and proxy credentials never in messages. Local proxies only: the
// target host names do not resolve, so a 200 proves the proxy carried it.
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { bypassed, parseProxyUrl, proxyFor, proxySecrets, redactProxyUrl, setProxyConfig, describeProxy } from '../src/http/proxy';
import { sendRequest, singleConnectionDispatcher } from '../src/http/send';
import { parseArgs } from '../src/mcp/server';
import { PlainwireTools } from '../src/mcp/tools';

const servers: net.Server[] = [];
const listen = (s: net.Server) => new Promise<number>((r) => { servers.push(s); s.listen(0, '127.0.0.1', () => r((s.address() as net.AddressInfo).port)); });
afterAll(() => { for (const s of servers) s.close(); });

let httpPort = 0, httpsPort = 0;
interface Seen { connects: string[]; auth: (string | undefined)[] }
function connectProxy(needAuth?: string): { seen: Seen; server: net.Server } {
  const seen: Seen = { connects: [], auth: [] };
  const server = net.createServer((c) => {
    let buf = Buffer.alloc(0);
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      const end = buf.indexOf('\r\n\r\n');
      if (end < 0) return;
      c.off('data', onData);
      const head = buf.subarray(0, end).toString('latin1').split('\r\n');
      const [, target] = head[0].split(' ');
      const auth = head.find((l) => /^proxy-authorization:/i.test(l))?.split(': ')[1];
      seen.connects.push(target); seen.auth.push(auth);
      if (needAuth && auth !== `Basic ${Buffer.from(needAuth).toString('base64')}`) { c.end('HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic\r\n\r\n'); return; }
      const port = Number(target.split(':').pop());
      const up = net.connect(port === 443 ? httpsPort : port === 80 ? httpPort : port, '127.0.0.1', () => {
        c.write('HTTP/1.1 200 Connection established\r\n\r\n');
        const rest = buf.subarray(end + 4); if (rest.length) up.write(rest);
        c.pipe(up); up.pipe(c);
      });
      up.on('error', () => c.destroy()); c.on('error', () => up.destroy());
    };
    c.on('data', onData);
  });
  return { seen, server };
}
function socksProxy(user: string, pass: string): { seen: string[]; server: net.Server } {
  const seen: string[] = [];
  const server = net.createServer((c) => {
    let stage = 0; let buf = Buffer.alloc(0);
    c.on('data', function onData(d: Buffer) {
      buf = Buffer.concat([buf, d]);
      if (stage === 0 && buf.length >= 2 + buf[1]) { const methods = [...buf.subarray(2, 2 + buf[1])]; buf = buf.subarray(2 + buf[1]); c.write(Buffer.from([5, methods.includes(2) ? 2 : 0xff])); stage = methods.includes(2) ? 1 : 9; }
      if (stage === 1 && buf.length >= 2 && buf.length >= 3 + buf[1] && buf.length >= 3 + buf[1] + buf[2 + buf[1]]) {
        const ul = buf[1], u = buf.subarray(2, 2 + ul).toString(), pl = buf[2 + ul], p = buf.subarray(3 + ul, 3 + ul + pl).toString();
        buf = buf.subarray(3 + ul + pl);
        const ok = u === user && p === pass; c.write(Buffer.from([1, ok ? 0 : 1])); stage = ok ? 2 : 9; if (!ok) c.end();
      }
      if (stage === 2 && buf.length >= 5 && buf[3] === 3 && buf.length >= 7 + buf[4]) {
        const host = buf.subarray(5, 5 + buf[4]).toString(); const port = buf.readUInt16BE(5 + buf[4]);
        seen.push(`${host}:${port}`); c.off('data', onData); stage = 3;
        const up = net.connect(httpPort, '127.0.0.1', () => { c.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0])); c.pipe(up); up.pipe(c); });
        up.on('error', () => c.destroy());
      }
    });
    c.on('error', () => undefined);
  });
  return { seen, server };
}

beforeAll(async () => {
  httpPort = await listen(http.createServer((q, r) => r.end(`plain ${q.headers.host} ${q.url}`)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-proxy-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=api.example.invalid'], { stdio: 'ignore' });
  httpsPort = await listen(https.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) }, (q, r) => r.end(`secure ${q.headers.host}`)));
});
const savedEnv = { ...process.env };
afterEach(() => {
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'all_proxy', 'no_proxy']) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
  setProxyConfig({ useEnv: true });
});
const get = (url: string) => ({ method: 'GET', url, headers: [] as [string, string][], body: undefined, missingVars: [] as string[] });

describe('proxy config', () => {
  it('parses http, https, socks5, socks5h and bare host:port; rejects others with credentials masked', () => {
    expect(parseProxyUrl('proxy.corp:3128')).toMatchObject({ protocol: 'http:', host: 'proxy.corp', port: 3128 });
    expect(parseProxyUrl('https://p')).toMatchObject({ protocol: 'https:', port: 443 });
    expect(parseProxyUrl('socks5h://u:p%40ss@p:9050')).toMatchObject({ protocol: 'socks5h:', username: 'u', password: 'p@ss', port: 9050 });
    expect(parseProxyUrl('socks://p')).toMatchObject({ protocol: 'socks5:', port: 1080 });
    expect(() => parseProxyUrl('socks4://u:hunter22@p')).toThrow(/not supported/);
    try { parseProxyUrl('http://u:hunter22@[bad'); } catch (e) { expect((e as Error).message).not.toContain('hunter22'); }
  });

  it('redacts userinfo and describes without credentials', () => {
    expect(redactProxyUrl('failed via http://bob:hunter22@proxy:8080/')).toBe('failed via http://***@proxy:8080/');
    expect(describeProxy(parseProxyUrl('http://bob:hunter22@proxy:8080'))).toBe('http://***@proxy:8080 (from setting)');
  });

  it('NO_PROXY matching', () => {
    expect(bypassed('api.corp', 443, ['.corp'])).toBe(true);
    expect(bypassed('corp', 443, ['.corp'])).toBe(true);
    expect(bypassed('a.example.com', 443, ['example.com'])).toBe(true);
    expect(bypassed('notexample.com', 443, ['example.com'])).toBe(false);
    expect(bypassed('x.corp', 443, ['*.corp'])).toBe(true);
    expect(bypassed('h', 8080, ['h:8080'])).toBe(true);
    expect(bypassed('h', 443, ['h:8080'])).toBe(false);
    expect(bypassed('anything', 1, ['*'])).toBe(true);
    expect(bypassed('10.0.0.5', 80, [' 10.0.0.5 '])).toBe(true);
  });

  it('setting beats env; env picks HTTPS_PROXY for https and HTTP_PROXY for http; ALL_PROXY fallback; NO_PROXY; loopback always direct', () => {
    const env = { HTTPS_PROXY: 'http://s:1', HTTP_PROXY: 'http://h:2', NO_PROXY: 'skip.me' };
    expect(proxyFor(new URL('https://a.b/'), { url: 'socks5h://x:3' }, env)?.host).toBe('x');
    expect(proxyFor(new URL('https://a.b/'), { useEnv: true }, env)?.host).toBe('s');
    expect(proxyFor(new URL('http://a.b/'), { useEnv: true }, env)?.host).toBe('h');
    expect(proxyFor(new URL('wss://a.b/'), { useEnv: true }, { ALL_PROXY: 'socks5://all:4' })?.source).toBe('ALL_PROXY');
    expect(proxyFor(new URL('https://skip.me/'), { useEnv: true }, env)).toBeUndefined();
    expect(proxyFor(new URL('https://a.b/'), { useEnv: false }, env)).toBeUndefined();
    expect(proxyFor(new URL('http://localhost:3000/'), { url: 'http://x:1' }, {})).toBeUndefined();
    expect(proxyFor(new URL('http://127.0.0.1/'), { url: 'http://x:1' }, {})).toBeUndefined();
    expect(proxyFor(new URL('http://[::1]/'), { url: 'http://x:1' }, {})).toBeUndefined();
    expect(proxyFor(new URL('https://a.b/'), { url: 'http://x:1', bypass: ['a.b'] }, {})).toBeUndefined();
    expect(proxyFor(new URL('https://a.b/'), { url: 'http://x:1', username: 'u', password: 'pw' }, {})).toMatchObject({ username: 'u', password: 'pw' });
  });

  it('proxySecrets lists passwords from the setting, stored credentials and env URLs', () => {
    expect(proxySecrets({ url: 'http://u:fromsetting@p', password: 'stored-pw' }, { HTTPS_PROXY: 'http://e:fromenv@p' }).sort()).toEqual(['fromenv', 'fromsetting', 'stored-pw']);
  });
});

describe('sends through a proxy', () => {
  it('HTTP target via CONNECT (the host does not resolve; only the proxy can reach it)', async () => {
    const { seen, server } = connectProxy();
    const pp = await listen(server);
    const r = await sendRequest(get(`http://api.example.invalid:${httpPort}/hello`), { proxy: { url: `http://127.0.0.1:${pp}` } });
    expect(r.error).toBeUndefined();
    expect(r.body).toBe(`plain api.example.invalid:${httpPort} /hello`);
    expect(seen.connects).toEqual([`api.example.invalid:${httpPort}`]);
  });

  it('HTTPS target: TLS runs end to end inside the tunnel (SNI = target host); verification still applies', async () => {
    const { seen, server } = connectProxy();
    const pp = await listen(server);
    const strict = await sendRequest(get('https://api.example.invalid/'), { proxy: { url: `http://127.0.0.1:${pp}` } });
    expect(strict.status).toBe(0);
    expect(strict.error).toMatch(/certificate|TLS/i);
    const r = await sendRequest(get('https://api.example.invalid/'), { proxy: { url: `http://127.0.0.1:${pp}` }, verifyTls: false });
    expect(r.error).toBeUndefined();
    expect(r.body).toBe('secure api.example.invalid');
    expect(seen.connects).toContain('api.example.invalid:443');
  });

  it('proxy auth from stored credentials; 407 without them says so and never shows the password', async () => {
    const { seen, server } = connectProxy('bob:s3cret-pw');
    const pp = await listen(server);
    const ok = await sendRequest(get(`http://api.example.invalid:${httpPort}/`), { proxy: { url: `http://127.0.0.1:${pp}`, username: 'bob', password: 's3cret-pw' } });
    expect(ok.status).toBe(200);
    expect(seen.auth[0]).toBe(`Basic ${Buffer.from('bob:s3cret-pw').toString('base64')}`);
    const bad = await sendRequest(get(`http://api.example.invalid:${httpPort}/`), { proxy: { url: `http://bob:wrong-pw-123@127.0.0.1:${pp}` } });
    expect(bad.status).toBe(0);
    expect(bad.error).toMatch(/407/);
    expect(bad.error).toMatch(/rejected the credentials/);
    expect(bad.error).not.toContain('wrong-pw-123');
    const none = await sendRequest(get(`http://api.example.invalid:${httpPort}/`), { proxy: { url: `http://127.0.0.1:${pp}` } });
    expect(none.error).toMatch(/Set Proxy Credentials/);
  });

  it('SOCKS5h with username/password: the proxy resolves the host', async () => {
    const { seen, server } = socksProxy('sam', 'sock-pass-9');
    const pp = await listen(server);
    const r = await sendRequest(get('http://svc.example.invalid/x'), { proxy: { url: `socks5h://sam:sock-pass-9@127.0.0.1:${pp}` } });
    expect(r.error).toBeUndefined();
    expect(r.body).toBe('plain svc.example.invalid /x');
    expect(seen).toEqual(['svc.example.invalid:80']);
    const bad = await sendRequest(get('http://svc.example.invalid/x'), { proxy: { url: `socks5h://sam:nope-nope@127.0.0.1:${pp}` } });
    expect(bad.error).toMatch(/rejected the credentials/);
    expect(bad.error).not.toContain('nope-nope');
  });

  it('HTTP_PROXY from the environment is used by default; proxy: null and loopback go direct', async () => {
    const { seen, server } = connectProxy();
    const pp = await listen(server);
    process.env.HTTP_PROXY = `http://127.0.0.1:${pp}`;
    const r = await sendRequest(get(`http://env.example.invalid:${httpPort}/e`));
    expect(r.body).toBe(`plain env.example.invalid:${httpPort} /e`);
    const direct = await sendRequest(get(`http://127.0.0.1:${httpPort}/d`));
    expect(direct.body).toBe(`plain 127.0.0.1:${httpPort} /d`);
    expect(seen.connects).toEqual([`env.example.invalid:${httpPort}`]);
    const off = await sendRequest(get(`http://env.example.invalid:${httpPort}/e`), { proxy: null });
    expect(off.status).toBe(0); // DNS fails: proved it did not use the proxy
  });

  it('a malformed or unreachable proxy fails closed (nothing sent directly); messages mask the password', async () => {
    const bad = await sendRequest(get(`http://127.0.0.2:${httpPort}/`), { proxy: { url: 'ftp://u:topsecret1@x' } });
    expect(bad.status).toBe(0);
    expect(bad.error).toMatch(/not supported.*Nothing was sent/);
    expect(bad.error).not.toContain('topsecret1');
    const closed = net.createServer(); const cp = await listen(closed); closed.close();
    const down = await sendRequest(get(`http://api.example.invalid:${httpPort}/`), { proxy: { url: `http://u:topsecret2@127.0.0.1:${cp}` } });
    expect(down.status).toBe(0);
    expect(down.error).toMatch(/Could not connect to proxy 127\.0\.0\.1/);
    expect(down.error).not.toContain('topsecret2');
  });

  it('the NTLM single-connection dispatcher follows the process-wide proxy', async () => {
    const { seen, server } = connectProxy();
    const pp = await listen(server);
    setProxyConfig({ url: `http://127.0.0.1:${pp}` });
    const d = await singleConnectionDispatcher(true);
    try {
      const r = await sendRequest(get(`http://ntlm.example.invalid:${httpPort}/n`), { dispatcher: d });
      expect(r.body).toBe(`plain ntlm.example.invalid:${httpPort} /n`);
      expect(seen.connects).toEqual([`ntlm.example.invalid:${httpPort}`]);
    } finally { await d.close?.(); }
  });
});

describe('MCP server proxy flags', () => {
  it('--proxy, --proxy-bypass, --no-proxy-env; the password is masked by the tools redactor', () => {
    const cfg = parseArgs(['--workspace', os.tmpdir(), '--proxy', 'http://u:mcp-proxy-pw@p:3128', '--proxy-bypass', 'a.corp,b.corp', '--no-proxy-env']);
    expect(cfg.proxy).toEqual({ url: 'http://u:mcp-proxy-pw@p:3128', bypass: ['a.corp', 'b.corp'], useEnv: false });
    expect(parseArgs(['--workspace', os.tmpdir()]).proxy).toEqual({ url: undefined, bypass: [], useEnv: true });
    const tools = new PlainwireTools(cfg);
    expect(tools.redactor.redact('x mcp-proxy-pw y')).not.toContain('mcp-proxy-pw');
  });
});
