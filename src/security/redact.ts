/**
 * Secret redaction for anything shown or kept: responses, history, runner
 * output, error strings. Memory only. Values are registered at send time
 * (resolved OAuth2 client secrets, access tokens, derived Basic credentials).
 */
export const REDACTED = '<masked>';
/** Very short values would mask ordinary text; they are not registered. */
const MIN_SECRET_LEN = 4;

export class Redactor {
  private secrets = new Set<string>();

  add(...values: (string | undefined)[]): void {
    for (const v of values) {
      if (!v || v.length < MIN_SECRET_LEN) continue;
      this.secrets.add(v);
      // Echoed back in a form body or query string.
      this.secrets.add(encodeURIComponent(v));
      this.secrets.add(new URLSearchParams([['', v]]).toString().slice(1));
    }
  }

  get size(): number {
    return this.secrets.size;
  }

  redact = (text: string): string => {
    if (!text || !this.secrets.size) return text;
    let out = text;
    // Longest first so a secret that contains another is masked whole.
    for (const s of [...this.secrets].sort((a, b) => b.length - a.length)) {
      if (out.includes(s)) out = out.split(s).join(REDACTED);
    }
    return out;
  };

  clear(): void {
    this.secrets.clear();
  }
}

/**
 * How a stream session shows what it receives. The user's own request panel shows incoming
 * messages, response headers/metadata and close reasons as received (like the HTTP response
 * panel); MCP and every other consumer keep the default (masked). Errors and the request side
 * (handshake request headers, sent messages) are masked either way.
 */
export interface StreamDisplay {
  unmaskIncoming?: boolean;
}

/** Per VS Code session redactor shared by the editor and the runner. */
export const sessionRedactor = new Redactor();

/**
 * Fresh-token masking for MCP results only. The Redactor masks values Plainwire
 * knows about; a token the server mints in the response (login, refresh, a
 * JWT in a stream event) is unknown to it. This masks by shape instead:
 * - JWTs (three base64url segments, header starting "eyJ") anywhere in text;
 * - values of token-shaped JSON fields ("access_token", "refreshToken",
 *   "id_token", "client_secret", "password", "apiKey", ...), both as object
 *   keys and inside JSON text (response bodies, stream messages);
 * - the same names in form-encoded text (access_token=...&...).
 * "token_type" and similar descriptive fields are kept. The request panel does
 * not use this: it shows responses as received.
 */
const JWT_RE = /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g;
const TOKEN_KEYS = new Set(['authorization', 'auth', 'bearer', 'jwt', 'secret', 'password', 'passwd', 'pwd', 'apikey', 'privatekey', 'cookie', 'setcookie', 'sessiontoken', 'credentials', 'otp']);

export function isTokenKey(key: string): boolean {
  const k = key.toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!k || /(type|expires|expiresin|expiry|ttl|scope|url|uri|endpoint|name|id)$/.test(k) && !TOKEN_KEYS.has(k)) {
    // "token_type", "tokenUrl", "access_token_expires_in" are descriptive; "id_token" ends in "token", not "id".
    return false;
  }
  return TOKEN_KEYS.has(k) || /(token|secret|password|apikey|privatekey)$/.test(k);
}

const JSON_FIELD_RE = /("((?:[^"\\]|\\.){1,64})"\s*:\s*")((?:[^"\\]|\\.)*)(")/g;
const FORM_FIELD_RE = /(^|[?&\s])([A-Za-z_][A-Za-z0-9_.-]{0,63})=([^&\s"]+)/g;

export function maskTokenText(text: string): string {
  if (!text) return text;
  let out = text.replace(JWT_RE, REDACTED);
  out = out.replace(JSON_FIELD_RE, (m, pre: string, key: string, val: string, post: string) => (val && val !== REDACTED && isTokenKey(key) ? pre + REDACTED + post : m));
  out = out.replace(FORM_FIELD_RE, (m, pre: string, key: string, val: string) => (val !== REDACTED && isTokenKey(key) ? `${pre}${key}=${REDACTED}` : m));
  return out;
}

/** Deep copy of `value` with token-shaped fields and JWTs masked (see maskTokenText). */
export function maskTokenShapes<T>(value: T): T {
  const walk = (v: unknown, key?: string): unknown => {
    if (typeof v === 'string') return key !== undefined && v && v !== REDACTED && isTokenKey(key) ? REDACTED : maskTokenText(v);
    if (Array.isArray(v)) return v.map((x) => walk(x));
    if (v && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = walk(x, k);
      return o;
    }
    return v;
  };
  return walk(value) as T;
}
