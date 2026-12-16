/**
 * Outbound proxy for HTTP sends (docs/PROXY.md): HTTP and HTTPS proxies (CONNECT
 * tunnel) and SOCKS5 / SOCKS5h, from the user's setting or the standard
 * environment variables. No dependency: the tunnel is a custom `connect`
 * function on Node's own undici Agent class.
 *
 * Proxy credentials (URL userinfo or the stored username/password) are only
 * written to the proxy socket. Every message built here uses redactProxyUrl().
 */
import * as net from 'node:net';
import * as tls from 'node:tls';
import * as dns from 'node:dns';

export interface ProxyConfig {
  /** Explicit proxy URL: http://, https://, socks5:// or socks5h://. Empty: use the environment (when useEnv). */
  url?: string;
  /** Hosts that never use the proxy (NO_PROXY syntax: "example.com", ".corp", "*.corp", "10.1.2.3", "host:8080", "*"). */
  bypass?: string[];
  /** Respect HTTPS_PROXY / HTTP_PROXY / ALL_PROXY / NO_PROXY when no explicit URL is set. Default true. */
  useEnv?: boolean;
  /** Credentials kept outside settings (VS Code SecretStorage). Used when the URL has none. */
  username?: string;
  password?: string;
}

export interface ResolvedProxy {
  protocol: 'http:' | 'https:' | 'socks5:' | 'socks5h:';
  host: string;
  port: number;
  username?: string;
  password?: string;
  /** Where the proxy came from, for messages ("setting", "HTTPS_PROXY", ...). */
  source: string;
}

const DEFAULT_PORT: Record<string, number> = { 'http:': 80, 'https:': 443, 'socks5:': 1080, 'socks5h:': 1080 };

/** The URL with any user:password removed ("http://***@proxy:8080"). Safe for messages and logs. */
export function redactProxyUrl(s: string): string {
  return String(s).replace(/(\b[a-z][a-z0-9+.-]*:\/\/)[^/@\s]*@/gi, '$1***@');
}

/** Parses a proxy URL. A bare "host:port" means http://. Throws with a redacted message. */
export function parseProxyUrl(raw: string, source = 'setting'): ResolvedProxy {
  const text = raw.trim();
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `http://${text}`);
  } catch {
    throw new Error(`Proxy from ${source} is not a valid URL: ${redactProxyUrl(text)}`);
  }
  const protocol = u.protocol === 'socks:' ? 'socks5:' : u.protocol;
  if (!(protocol in DEFAULT_PORT)) throw new Error(`Proxy from ${source} uses ${u.protocol}//, which is not supported (use http://, https://, socks5:// or socks5h://).`);
  if (!u.hostname) throw new Error(`Proxy from ${source} has no host.`);
  return {
    protocol: protocol as ResolvedProxy['protocol'],
    host: u.hostname.replace(/^\[|\]$/g, ''),
    port: u.port ? Number(u.port) : DEFAULT_PORT[protocol],
    username: u.username ? decodeURIComponent(u.username) : undefined,
    password: u.password ? decodeURIComponent(u.password) : undefined,
    source,
  };
}

const LOOPBACK = /^(localhost|.*\.localhost|127(?:\.\d{1,3}){3}|::1|0\.0\.0\.0)$/i;

/** True when `host:port` matches a NO_PROXY style entry list. */
export function bypassed(hostname: string, port: number, entries: string[]): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  for (const raw of entries) {
    let e = raw.trim().toLowerCase();
    if (!e) continue;
    if (e === '*') return true;
    let ePort: number | undefined;
    const m = e.match(/^(.*?):(\d+)$/);
    if (m && !e.startsWith('[') && m[1].indexOf(':') < 0) { e = m[1]; ePort = Number(m[2]); }
    e = e.replace(/^\[|\]$/g, '');
    if (ePort !== undefined && ePort !== port) continue;
    if (e.startsWith('*.')) e = e.slice(1);
    if (e.startsWith('.')) { if (host.endsWith(e) || host === e.slice(1)) return true; continue; }
    if (host === e || host.endsWith('.' + e)) return true;
  }
  return false;
}

/**
 * The proxy for one target URL, or undefined for a direct connection.
 * Order: explicit setting, then (when useEnv) HTTPS_PROXY / HTTP_PROXY / ALL_PROXY.
 * Loopback targets never use a proxy. Throws on a malformed proxy URL (fail
 * closed: nothing is sent directly when the user asked for a proxy).
 */
export function proxyFor(target: URL, cfg: ProxyConfig | undefined, env: NodeJS.ProcessEnv = process.env): ResolvedProxy | undefined {
  if (!cfg) return undefined;
  const port = target.port ? Number(target.port) : target.protocol === 'https:' || target.protocol === 'wss:' ? 443 : 80;
  const host = target.hostname.replace(/^\[|\]$/g, '');
  const e = (k: string) => env[k] ?? env[k.toLowerCase()];
  let p: ResolvedProxy | undefined;
  const bypass = [...(cfg.bypass ?? [])];
  if (cfg.url && cfg.url.trim()) {
    p = parseProxyUrl(cfg.url, 'the proxy setting'); // parsed first: a bad setting fails every send, loopback included
  } else if (cfg.useEnv !== false) {
    const secure = target.protocol === 'https:' || target.protocol === 'wss:';
    const name = secure ? (e('HTTPS_PROXY') ? 'HTTPS_PROXY' : e('ALL_PROXY') ? 'ALL_PROXY' : '') : (e('HTTP_PROXY') ? 'HTTP_PROXY' : e('ALL_PROXY') ? 'ALL_PROXY' : '');
    const raw = name ? e(name) : '';
    if (raw && raw.trim()) p = parseProxyUrl(raw, name);
    bypass.push(...(e('NO_PROXY') ?? '').split(','));
  }
  if (!p || LOOPBACK.test(host) || bypassed(host, port, bypass)) return undefined;
  if (!p.username && cfg.username) { p.username = cfg.username; p.password = cfg.password; }
  return p;
}

/** One-line description for status messages (never credentials). */
export function describeProxy(p: ResolvedProxy): string {
  return `${p.protocol}//${p.username ? '***@' : ''}${p.host.includes(':') ? `[${p.host}]` : p.host}:${p.port} (from ${p.source})`;
}

// ---------------------------------------------------------------- tunnel

type Sock = net.Socket;

function connectTcp(host: string, port: number, signalMs: number): Promise<Sock> {
  return new Promise((resolve, reject) => {
    const s = net.connect({ host, port });
    const t = setTimeout(() => { s.destroy(); reject(new Error(`Proxy ${host}:${port} did not answer within ${signalMs} ms`)); }, signalMs);
    s.once('connect', () => { clearTimeout(t); resolve(s); });
    s.once('error', (err) => { clearTimeout(t); reject(new Error(`Could not connect to proxy ${host}:${port}: ${(err as NodeJS.ErrnoException).code ?? err.message}`)); });
  });
}

function upgradeTls(sock: Sock, opts: tls.ConnectionOptions, what: string): Promise<tls.TLSSocket> {
  return new Promise((resolve, reject) => {
    const t = tls.connect({ ...opts, socket: sock });
    t.once('secureConnect', () => resolve(t));
    t.once('error', (err) => { sock.destroy(); reject(Object.assign(new Error(`TLS to ${what} failed: ${err.message}`), { code: (err as NodeJS.ErrnoException).code })); });
  });
}

/** Reads from the socket until `done(buf)` returns a value; leftover bytes are pushed back. */
function readUntil<T>(sock: Sock, done: (b: Buffer) => { value: T; used: number } | undefined, what: string): Promise<T> {
  return new Promise((resolve, reject) => {
    let buf = Buffer.alloc(0);
    const cleanup = () => { sock.off('data', onData); sock.off('error', onErr); sock.off('close', onClose); };
    const onData = (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > 64 * 1024) { cleanup(); sock.destroy(); reject(new Error(`${what}: reply too large`)); return; }
      let r: { value: T; used: number } | undefined;
      try { r = done(buf); } catch (e) { cleanup(); sock.destroy(); reject(e); return; }
      if (!r) return;
      cleanup();
      sock.pause();
      if (r.used < buf.length) sock.unshift(buf.subarray(r.used));
      resolve(r.value);
    };
    const onErr = (e: Error) => { cleanup(); reject(new Error(`${what}: ${e.message}`)); };
    const onClose = () => { cleanup(); reject(new Error(`${what}: the proxy closed the connection`)); };
    sock.on('data', onData); sock.once('error', onErr); sock.once('close', onClose);
    sock.resume();
  });
}

async function httpConnect(sock: Sock, p: ResolvedProxy, host: string, port: number): Promise<void> {
  const authority = `${host.includes(':') ? `[${host}]` : host}:${port}`;
  const lines = [`CONNECT ${authority} HTTP/1.1`, `Host: ${authority}`];
  if (p.username !== undefined) lines.push(`Proxy-Authorization: Basic ${Buffer.from(`${p.username}:${p.password ?? ''}`).toString('base64')}`);
  sock.write(lines.join('\r\n') + '\r\n\r\n');
  const status = await readUntil(sock, (b) => {
    const end = b.indexOf('\r\n\r\n');
    if (end < 0) return undefined;
    const first = b.subarray(0, b.indexOf('\r\n')).toString('latin1');
    const m = first.match(/^HTTP\/1\.[01] (\d{3})(.*)$/);
    if (!m) throw new Error('Proxy sent a reply that is not HTTP');
    return { value: [Number(m[1]), m[2].trim()] as [number, string], used: end + 4 };
  }, 'Proxy CONNECT');
  if (status[0] !== 200) {
    sock.destroy();
    const hint = status[0] === 407 ? (p.username ? ' (the proxy rejected the credentials)' : ' (the proxy needs credentials: run "Plainwire: Set Proxy Credentials")') : '';
    throw Object.assign(new Error(`Proxy refused the tunnel to ${authority}: ${status[0]} ${status[1]}${hint}`), { local: true });
  }
}

async function socks5Connect(sock: Sock, p: ResolvedProxy, host: string, port: number): Promise<void> {
  const what = 'SOCKS5 proxy';
  const auth = p.username !== undefined;
  sock.write(Buffer.from(auth ? [5, 2, 0, 2] : [5, 1, 0]));
  const method = await readUntil(sock, (b) => (b.length >= 2 ? { value: b[1], used: 2 } : undefined), what);
  if (method === 2) {
    if (!auth) throw new Error(`${what} asked for credentials; none are set`);
    const u = Buffer.from(p.username ?? ''), pw = Buffer.from(p.password ?? '');
    if (u.length > 255 || pw.length > 255) throw new Error(`${what}: username or password longer than 255 bytes`);
    sock.write(Buffer.concat([Buffer.from([1, u.length]), u, Buffer.from([pw.length]), pw]));
    const ok = await readUntil(sock, (b) => (b.length >= 2 ? { value: b[1], used: 2 } : undefined), what);
    if (ok !== 0) { sock.destroy(); throw Object.assign(new Error(`${what} rejected the credentials`), { local: true }); }
  } else if (method !== 0) {
    sock.destroy();
    throw Object.assign(new Error(`${what} accepts none of the offered auth methods${auth ? '' : ' (it may need credentials)'}`), { local: true });
  }
  let addr: Buffer;
  const v = net.isIP(host);
  let target = host;
  if (!v && p.protocol === 'socks5:') target = (await dns.promises.lookup(host)).address; // socks5: resolve locally; socks5h: the proxy resolves
  const tv = net.isIP(target);
  if (tv === 4) addr = Buffer.from([1, ...target.split('.').map(Number)]);
  else if (tv === 6) {
    const b = Buffer.alloc(17); b[0] = 4;
    const parts = expandV6(target);
    parts.forEach((x, i) => b.writeUInt16BE(x, 1 + i * 2));
    addr = b;
  } else {
    const n = Buffer.from(target);
    if (n.length > 255) throw new Error(`${what}: host name too long`);
    addr = Buffer.concat([Buffer.from([3, n.length]), n]);
  }
  const pb = Buffer.alloc(2); pb.writeUInt16BE(port);
  sock.write(Buffer.concat([Buffer.from([5, 1, 0]), addr, pb]));
  const rep = await readUntil(sock, (b) => {
    if (b.length < 5) return undefined;
    const len = b[3] === 1 ? 4 : b[3] === 4 ? 16 : b[3] === 3 ? 1 + b[4] : -1;
    if (len < 0) throw new Error(`${what} sent an invalid reply`);
    return b.length >= 4 + len + 2 ? { value: b[1], used: 4 + len + 2 } : undefined;
  }, what);
  if (rep !== 0) {
    sock.destroy();
    const why = ['', 'general failure', 'not allowed by ruleset', 'network unreachable', 'host unreachable', 'connection refused', 'TTL expired', 'command not supported', 'address type not supported'][rep] ?? `code ${rep}`;
    throw Object.assign(new Error(`${what} could not reach ${host}:${port}: ${why}`), { local: true });
  }
}

function expandV6(a: string): number[] {
  const [head, tail] = a.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined ? (tail ? tail.split(':') : []) : [];
  const fill = tail !== undefined ? new Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((x) => parseInt(x, 16) || 0);
}

/** Opens a socket to host:port through the proxy (TLS to the target is left to the caller). */
export async function openTunnel(p: ResolvedProxy, host: string, port: number, timeoutMs = 30_000): Promise<Sock> {
  let sock: Sock = await connectTcp(p.host, p.port, timeoutMs);
  try {
    if (p.protocol === 'https:') sock = await upgradeTls(sock, { servername: net.isIP(p.host) ? undefined : p.host }, `proxy ${p.host}`);
    if (p.protocol === 'socks5:' || p.protocol === 'socks5h:') await socks5Connect(sock, p, host, port);
    else await httpConnect(sock, p, host, port);
    sock.resume();
    return sock;
  } catch (e) {
    sock.destroy();
    throw e;
  }
}

interface UndiciConnectOpts { hostname: string; host?: string; protocol: string; port: string | number; servername?: string }
type ConnectCb = (err: Error | null, socket: Sock | null) => void;

/**
 * An undici `connect` function: proxied origins get a tunnel (then TLS for
 * https), bypassed ones a direct connection. `tlsOpts` carries verifyTls and
 * client certificates for the target, exactly as a direct send would.
 */
export function proxyConnector(cfg: ProxyConfig, tlsOpts: tls.ConnectionOptions = {}, env: NodeJS.ProcessEnv = process.env) {
  return (o: UndiciConnectOpts, cb: ConnectCb): void => {
    const secure = o.protocol === 'https:';
    const port = Number(o.port) || (secure ? 443 : 80);
    const host = o.hostname.replace(/^\[|\]$/g, '');
    const url = new URL(`${o.protocol}//${o.hostname.includes(':') && !o.hostname.startsWith('[') ? `[${o.hostname}]` : o.hostname}:${port}/`);
    let p: ResolvedProxy | undefined;
    try { p = proxyFor(url, cfg, env); } catch (e) { cb(e as Error, null); return; }
    const servername = o.servername || (net.isIP(host) ? undefined : host);
    const finish = (raw: Sock) => {
      if (!secure) { cb(null, raw); return; }
      upgradeTls(raw, { ...tlsOpts, servername, ALPNProtocols: ['http/1.1'] }, host).then((t) => cb(null, t), (e) => cb(e, null));
    };
    if (!p) {
      const s = net.connect({ host, port });
      s.once('connect', () => finish(s));
      s.once('error', (e) => cb(e, null));
      return;
    }
    openTunnel(p, host, port).then(finish, (e) => cb(e, null));
  };
}

/** Proxy passwords and usernames visible to this process (config and env URLs), for a redactor. */
export function proxySecrets(cfg: ProxyConfig | undefined, env: NodeJS.ProcessEnv = process.env): string[] {
  const out: string[] = [];
  const add = (raw: string | undefined) => {
    if (!raw || !raw.trim()) return;
    try { const p = parseProxyUrl(raw); if (p.password) out.push(p.password); } catch { /* not a URL */ }
  };
  if (cfg) { add(cfg.url); if (cfg.password) out.push(cfg.password); }
  for (const k of ['HTTPS_PROXY', 'HTTP_PROXY', 'ALL_PROXY']) { add(env[k]); add(env[k.toLowerCase()]); }
  return out;
}

// ---------------------------------------------------------------- process-wide setting

let active: ProxyConfig | undefined = { useEnv: true };

/** Set by the extension from settings (and on change), by the MCP server from its flags. */
export function setProxyConfig(cfg: ProxyConfig | undefined): void { active = cfg; }
export function getProxyConfig(): ProxyConfig | undefined { return active; }

/** One line for the request Settings tab: how a send to this URL connects. Never contains credentials. */
export function proxyStatusLine(url: string, cfg: ProxyConfig | undefined, env: NodeJS.ProcessEnv = process.env): string {
  let u: URL;
  try { u = new URL(url); } catch { return cfg?.url ? `Proxy: ${redactProxyUrl(cfg.url)} (set a full URL to see if it applies here).` : 'No proxy configured: requests connect directly.'; }
  try {
    const p = proxyFor(u, cfg, env);
    if (p) return `This request goes through the ${p.protocol.replace(':', '').toUpperCase()} proxy ${p.host}:${p.port} (from ${p.source})${p.username ? ', with credentials' : ''}.`;
    const configured = !!cfg?.url?.trim() || (cfg?.useEnv !== false && !!(env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy || env.ALL_PROXY || env.all_proxy));
    return configured ? `A proxy is configured, but ${u.hostname} connects directly (loopback or bypass list).` : 'No proxy configured: requests connect directly.';
  } catch (e) {
    return `The proxy setting is invalid, so sends fail (no direct fallback): ${redactProxyUrl((e as Error).message)}`;
  }
}

/** True when some proxy could apply to this URL under the active config. */
export function proxyApplies(url: URL, cfg: ProxyConfig | undefined = active, env: NodeJS.ProcessEnv = process.env): boolean {
  return !!proxyFor(url, cfg, env);
}
