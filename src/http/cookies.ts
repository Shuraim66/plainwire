/**
 * Cookie jar (RFC 6265 subset). Pure logic, no vscode import; persistence is
 * the caller's job (see src/ui/cookieStore.ts). Cookie values are secrets:
 * nothing here logs them or puts them in error messages.
 *
 * Rules:
 * - Domain: no Domain attribute = host-only (exact host). A Domain attribute
 *   must domain-match the request host and contain a dot (no "com"); IP hosts
 *   are always host-only. No public-suffix list (documented limitation).
 * - Path: default-path from the request URL; matching per RFC 6265 5.1.4.
 * - Secure: only stored from https and only sent over https.
 * - __Secure- / __Host- prefixes enforced.
 * - Max-Age beats Expires; Max-Age <= 0 or a past Expires deletes.
 * - Same (name, domain, path) replaces. Longer paths are sent first.
 * - Session cookies (no expiry) persist until cleared, like Postman.
 */

export interface Cookie {
  name: string;
  value: string;
  domain: string; // lowercase, no leading dot
  hostOnly: boolean;
  path: string;
  secure: boolean;
  httpOnly: boolean;
  sameSite?: string;
  /** Epoch ms; undefined = session cookie. */
  expires?: number;
  created: number;
}

const MAX_COOKIE_BYTES = 4096;
const MAX_COOKIES = 1000;

const isIp = (h: string) => /^\d{1,3}(\.\d{1,3}){3}$/.test(h) || h.includes(':') || h.startsWith('[');

function normHost(url: URL): string {
  return url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
}

export function domainMatch(host: string, domain: string): boolean {
  if (host === domain) return true;
  return !isIp(host) && host.endsWith('.' + domain);
}

export function defaultPath(url: URL): string {
  const p = url.pathname;
  if (!p.startsWith('/')) return '/';
  const i = p.lastIndexOf('/');
  return i <= 0 ? '/' : p.slice(0, i);
}

export function pathMatch(reqPath: string, cookiePath: string): boolean {
  if (reqPath === cookiePath) return true;
  if (!reqPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith('/') || reqPath[cookiePath.length] === '/';
}

/** Parse one Set-Cookie header value received from `url`. Returns undefined if it must be ignored. */
export function parseSetCookie(header: string, url: URL, now = Date.now()): Cookie | undefined {
  if (header.length > MAX_COOKIE_BYTES) return undefined;
  const parts = header.split(';');
  const first = parts.shift() ?? '';
  const eq = first.indexOf('=');
  if (eq < 0) return undefined;
  const name = first.slice(0, eq).trim();
  const value = first.slice(eq + 1).trim();
  // eslint-disable-next-line no-control-regex
  if (!name || /[\s;,=\x00-\x1f\x7f]/.test(name)) return undefined;
  const host = normHost(url);
  const https = url.protocol === 'https:';
  let domainAttr: string | undefined;
  let path: string | undefined;
  let secure = false;
  let httpOnly = false;
  let sameSite: string | undefined;
  let maxAge: number | undefined;
  let expires: number | undefined;
  for (const raw of parts) {
    const i = raw.indexOf('=');
    const k = (i < 0 ? raw : raw.slice(0, i)).trim().toLowerCase();
    const v = i < 0 ? '' : raw.slice(i + 1).trim();
    if (k === 'domain' && v) domainAttr = v.replace(/^\./, '').toLowerCase();
    else if (k === 'path') path = v.startsWith('/') ? v : undefined;
    else if (k === 'secure') secure = true;
    else if (k === 'httponly') httpOnly = true;
    else if (k === 'samesite') sameSite = v;
    else if (k === 'max-age' && /^-?\d+$/.test(v)) maxAge = Number(v);
    else if (k === 'expires') {
      const t = Date.parse(v);
      if (!Number.isNaN(t)) expires = t;
    }
  }
  if (secure && !https) return undefined;
  let domain = host;
  let hostOnly = true;
  if (domainAttr) {
    if (isIp(host) || !domainAttr.includes('.')) {
      // IPs and single-label hosts (localhost): only an exact Domain is accepted, as host-only.
      if (domainAttr !== host) return undefined;
    } else {
      if (!domainMatch(host, domainAttr)) return undefined;
      domain = domainAttr;
      hostOnly = false;
    }
  }
  const cpath = path ?? defaultPath(url);
  if (name.startsWith('__Secure-') && !secure) return undefined;
  if (name.startsWith('__Host-') && (!secure || !hostOnly || cpath !== '/')) return undefined;
  let exp: number | undefined;
  if (maxAge !== undefined) exp = now + maxAge * 1000;
  else if (expires !== undefined) exp = expires;
  return { name, value, domain, hostOnly, path: cpath, secure, httpOnly, sameSite, expires: exp, created: now };
}

export const cookieKey = (c: Pick<Cookie, 'name' | 'domain' | 'path'>) => `${c.domain}\t${c.path}\t${c.name}`;

export class CookieJar {
  private cookies = new Map<string, Cookie>();

  constructor(initial: Cookie[] = []) {
    for (const c of initial) this.cookies.set(cookieKey(c), c);
  }

  /** Store Set-Cookie headers from a response to `url`. Returns true if the jar changed. */
  store(url: URL, setCookies: string[], now = Date.now()): boolean {
    let changed = false;
    for (const h of setCookies) {
      const c = parseSetCookie(h, url, now);
      if (!c) continue;
      const key = cookieKey(c);
      const old = this.cookies.get(key);
      if (c.expires !== undefined && c.expires <= now) {
        if (old) { this.cookies.delete(key); changed = true; }
        continue;
      }
      if (old) c.created = old.created;
      this.cookies.set(key, c);
      changed = true;
    }
    if (this.cookies.size > MAX_COOKIES) {
      const oldest = [...this.cookies.values()].sort((a, b) => a.created - b.created).slice(0, this.cookies.size - MAX_COOKIES);
      for (const c of oldest) this.cookies.delete(cookieKey(c));
    }
    return changed;
  }

  /** Cookies to send to `url`, expired ones dropped (and purged). */
  matching(url: URL, now = Date.now()): Cookie[] {
    this.purge(now);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return [];
    const host = normHost(url);
    const https = url.protocol === 'https:';
    const p = url.pathname || '/';
    return [...this.cookies.values()]
      .filter((c) => (c.hostOnly ? host === c.domain : domainMatch(host, c.domain)) && pathMatch(p, c.path) && (!c.secure || https))
      .sort((a, b) => b.path.length - a.path.length || a.created - b.created);
  }

  /** Value for a Cookie header, or undefined when nothing matches. */
  header(url: URL, now = Date.now()): string | undefined {
    const m = this.matching(url, now);
    return m.length ? m.map((c) => `${c.name}=${c.value}`).join('; ') : undefined;
  }

  purge(now = Date.now()): boolean {
    let changed = false;
    for (const [k, c] of this.cookies) if (c.expires !== undefined && c.expires <= now) { this.cookies.delete(k); changed = true; }
    return changed;
  }

  list(now = Date.now()): Cookie[] {
    this.purge(now);
    return [...this.cookies.values()].sort((a, b) => a.domain.localeCompare(b.domain) || a.path.localeCompare(b.path) || a.name.localeCompare(b.name));
  }

  /** Insert or replace a cookie as-is (manual edit). */
  put(c: Cookie): void {
    this.cookies.set(cookieKey(c), c);
  }

  remove(key: string): boolean {
    return this.cookies.delete(key);
  }

  clear(): void {
    this.cookies.clear();
  }

  get size(): number {
    return this.cookies.size;
  }

  toJSON(): Cookie[] {
    return this.list();
  }
}

/**
 * Merge jar cookies into request headers. Precedence: a manual Cookie header
 * in the request wins per cookie name; jar cookies whose names are not in the
 * manual header are appended after it. Returns new headers (input untouched).
 */
export function mergeCookieHeader(headers: [string, string][], jarHeader: string | undefined): [string, string][] {
  if (!jarHeader) return headers;
  const idx = headers.findIndex(([k]) => k.toLowerCase() === 'cookie');
  if (idx < 0) return [...headers, ['Cookie', jarHeader]];
  const manual = headers[idx][1];
  const names = new Set(manual.split(';').map((p) => p.split('=')[0].trim()).filter(Boolean));
  const extra = jarHeader.split('; ').filter((p) => !names.has(p.split('=')[0].trim()));
  if (!extra.length) return headers;
  const out = headers.slice();
  out[idx] = [headers[idx][0], manual.trim().replace(/;\s*$/, '') + (manual.trim() ? '; ' : '') + extra.join('; ')];
  return out;
}

/** Mask the value in a Set-Cookie header for display: "sid=•••; Path=/; HttpOnly". */
export function maskSetCookie(v: string): string {
  const i = v.indexOf(';');
  const first = i < 0 ? v : v.slice(0, i);
  const eq = first.indexOf('=');
  if (eq < 0) return v;
  return `${first.slice(0, eq)}=•••` + (i < 0 ? '' : v.slice(i));
}
