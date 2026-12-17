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
