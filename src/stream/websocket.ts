/**
 * WebSocket connection for the request editor. Uses the bundled `ws` package
 * (VS Code's Node runtime has no WebSocket client that can send custom
 * headers). User-initiated only; one connection per editor panel.
 *
 * Every string emitted (messages, close reasons, errors, handshake headers)
 * goes through the redactor first. No vscode import.
 */
import WebSocket from 'ws';
import { Redactor, StreamDisplay } from '../security/redact';
import type { ClientRequest } from 'node:http';
import { PreparedStream } from './prepare';

export type StreamState = 'connecting' | 'open' | 'closing' | 'closed';

export interface TimelineEvent {
  /** ms since epoch. */
  at: number;
  kind: 'sent' | 'received' | 'ping' | 'pong' | 'open' | 'close' | 'error' | 'info' | 'event';
  /** sent/received/ping/pong: direction. */
  dir?: 'in' | 'out';
  /** Text shown (redacted, possibly truncated). */
  text: string;
  /** Byte size of the original payload. */
  size?: number;
  binary?: boolean;
  /** Binary frame whose bytes are valid UTF-8 text: `text` is the decoded text. */
  utf8?: boolean;
  /** Binary frames: hexdump (offset, hex bytes, ASCII column), capped at MAX_HEX bytes. Omitted when it would show a masked secret. */
  hex?: string;
  truncated?: boolean;
  /** close */
  code?: number;
  /** SSE fields. */
  event?: string;
  id?: string;
  retry?: number;
}

/** Text kept per timeline entry. Larger payloads are truncated for display (size still exact). */
export const MAX_SHOWN = 256 * 1024;
/** Largest message accepted from the server. */
export const MAX_PAYLOAD = 16 * 1024 * 1024;

export const CLOSE_CODES: Record<number, string> = {
  1000: 'Normal closure',
  1001: 'Going away',
  1002: 'Protocol error',
  1003: 'Unsupported data',
  1005: 'No status received',
  1006: 'Abnormal closure (no close frame)',
  1007: 'Invalid payload data',
  1008: 'Policy violation',
  1009: 'Message too big',
  1010: 'Mandatory extension missing',
  1011: 'Internal server error',
  1012: 'Service restart',
  1013: 'Try again later',
  1015: 'TLS handshake failure',
};

export function describeClose(code: number, reason: string): string {
  const name = CLOSE_CODES[code] ?? (code >= 4000 && code <= 4999 ? 'Application-defined' : 'Unknown');
  return `Closed ${code} (${name})${reason ? `: ${reason}` : ''}`;
}

export interface WsHandlers {
  onEvent(e: TimelineEvent): void;
  onState(s: StreamState, info?: { protocol?: string; status?: number }): void;
}

/** Bytes shown in a binary frame's hexdump (about 70 KB of text; the decoded text view goes up to MAX_SHOWN). */
export const MAX_HEX = 16 * 1024;

/** Classic hexdump: 8-digit offset, 16 hex bytes (split 8+8), |ASCII| column ('.' for non-printable). */
export function hexdump(buf: Uint8Array, max = MAX_HEX): string {
  const n = Math.min(buf.length, max);
  const lines: string[] = [];
  for (let off = 0; off < n; off += 16) {
    const row = buf.subarray(off, Math.min(off + 16, n));
    let hex = '';
    let ascii = '';
    for (let i = 0; i < 16; i++) {
      if (i === 8) hex += ' ';
      if (i < row.length) {
        hex += row[i].toString(16).padStart(2, '0') + ' ';
        ascii += row[i] >= 0x20 && row[i] < 0x7f ? String.fromCharCode(row[i]) : '.';
      } else hex += '   ';
    }
    lines.push(`${off.toString(16).padStart(8, '0')}  ${hex} |${ascii}|`);
  }
  if (buf.length > n) lines.push(`... ${buf.length - n} more bytes not shown`);
  return lines.join('\n');
}

/** Decode as UTF-8 if the bytes are valid UTF-8 and look like text (no control bytes other than tab/newline/CR). */
export function decodeUtf8Text(buf: Uint8Array): string | undefined {
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    return undefined;
  }
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) return undefined;
  return text;
}

/** What the timeline shows for a frame. Binary frames that are UTF-8 text (often JSON) are decoded; all binary frames get a hexdump. */
export function shownFrame(buf: Buffer, binary: boolean, redact: (s: string) => string): { text: string; truncated: boolean; utf8?: boolean; hex?: string } {
  const truncated = buf.length > MAX_SHOWN;
  if (!binary) return { text: redact((truncated ? buf.subarray(0, MAX_SHOWN) : buf).toString('utf8')), truncated };
  const head = truncated ? buf.subarray(0, MAX_SHOWN) : buf;
  // A frame cut at MAX_SHOWN may end inside a multi-byte character; decode the whole frame when it fits.
  const decoded = decodeUtf8Text(head) ?? (truncated ? decodeUtf8Text(head.subarray(0, Math.max(0, head.length - 3))) : undefined);
  let hex: string | undefined = hexdump(buf);
  if (decoded !== undefined) {
    const masked = redact(decoded);
    // The ASCII column would reveal what the text view masks: drop the hexdump then.
    if (masked !== decoded) hex = undefined;
    return { text: masked, truncated, utf8: true, hex };
  }
  // True binary: the ASCII column may still contain a registered secret.
  const latin = Buffer.from(buf.subarray(0, MAX_HEX)).toString('latin1');
  if (redact(latin) !== latin) hex = undefined;
  return { text: `[binary ${buf.length} bytes]${hex ? '' : ' (hexdump hidden: it contains a masked secret)'}`, truncated: buf.length > MAX_HEX, hex };
}

export class WsSession {
  private ws: WebSocket | undefined;
  private state: StreamState = 'closed';
  private connectTimer: NodeJS.Timeout | undefined;

  constructor(private readonly redactor: Redactor, private readonly h: WsHandlers, private readonly display: StreamDisplay = {}) {}

  /** Incoming text: as received in the user's panel (display.unmaskIncoming), masked otherwise. */
  private readonly incoming = (s: string): string => (this.display.unmaskIncoming ? s : this.redactor.redact(s));

  get current(): StreamState {
    return this.state;
  }

  private setState(s: StreamState, info?: { protocol?: string; status?: number }): void {
    this.state = s;
    this.h.onState(s, info);
  }

  private emit(e: Omit<TimelineEvent, 'at'>): void {
    this.h.onEvent({ at: Date.now(), ...e });
  }

  private err(msg: string): void {
    this.emit({ kind: 'error', text: this.redactor.redact(msg) });
  }

  connect(p: PreparedStream): void {
    this.close(1000, '');
    const redact = this.redactor.redact;
    const headers: Record<string, string> = {};
    for (const [k, v] of p.headers) {
      // ws sets these itself.
      if (/^(sec-websocket-(key|version|extensions)|connection|upgrade|host)$/i.test(k)) continue;
      if (/^sec-websocket-protocol$/i.test(k)) continue;
      headers[k] = headers[k] !== undefined ? `${headers[k]}, ${v}` : v;
    }
    this.setState('connecting');
    let ws: WebSocket;
    try {
      ws = new WebSocket(p.url, p.subprotocols, {
        headers,
        handshakeTimeout: p.timeoutMs,
        rejectUnauthorized: p.verifyTls,
        // Never follow redirects: auth headers must not travel to another host.
        followRedirects: false,
        maxPayload: MAX_PAYLOAD,
        perMessageDeflate: false,
      });
    } catch (e) {
      this.err(`Could not connect: ${(e as Error).message}`);
      this.setState('closed');
      return;
    }
    this.ws = ws;
    // The handshake ClientRequest (ws keeps it in _req until the upgrade): shown in the Handshake info.
    const handshakeReq = (ws as unknown as { _req?: ClientRequest | null })._req ?? undefined;
    // ws's handshakeTimeout covers the upgrade; this also covers DNS/TCP/TLS stalls.
    this.connectTimer = setTimeout(() => {
      if (this.ws === ws && ws.readyState === WebSocket.CONNECTING) {
        this.err(`Connection timed out after ${p.timeoutMs} ms.`);
        ws.terminate();
      }
    }, p.timeoutMs + 50);
    const mine = () => this.ws === ws;
    ws.on('upgrade', (res) => {
      if (!mine()) return;
      const lines = Object.entries(res.headers).map(([k, v]) => `${k}: ${this.incoming(Array.isArray(v) ? v.join(', ') : String(v ?? ''))}`);
      this.emit({ kind: 'info', text: `${handshakeRequestText(handshakeReq, redact)}\n\nHandshake ${res.statusCode} ${res.statusMessage ?? ''}\n${lines.join('\n')}` });
    });
    ws.on('open', () => {
      if (!mine()) return;
      clearTimeout(this.connectTimer);
      const proto = ws.protocol;
      this.emit({ kind: 'open', text: `Connected to ${redact(p.url)}${proto ? ` (subprotocol ${proto})` : p.subprotocols.length ? ' (server chose no subprotocol)' : ''}` });
      this.setState('open', { protocol: proto || undefined });
    });
    ws.on('unexpected-response', (_req, res) => {
      if (!mine()) return;
      clearTimeout(this.connectTimer);
      const chunks: Buffer[] = [];
      let n = 0;
      res.on('data', (c: Buffer) => {
        if (n < 4096) chunks.push(c);
        n += c.length;
      });
      const done = () => {
        const body = Buffer.concat(chunks).subarray(0, 4096).toString('utf8');
        const loc = res.headers.location ? ` Location: ${redact(String(res.headers.location))} (redirects are not followed for WebSocket).` : '';
        this.err(`Server refused the WebSocket upgrade: HTTP ${res.statusCode} ${res.statusMessage ?? ''}.${loc}${body ? `\n${redact(body)}` : ''}\n\n${handshakeRequestText(_req, redact)}`);
        ws.terminate();
        this.ws = undefined;
        this.setState('closed', { status: res.statusCode });
      };
      res.on('end', done);
      res.on('error', done);
      setTimeout(() => res.destroy(), 2000).unref();
    });
    ws.on('message', (data, isBinary) => {
      if (!mine()) return;
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer);
      const s = shownFrame(buf, isBinary, this.incoming);
      const e: Omit<TimelineEvent, 'at'> = { kind: 'received', dir: 'in', text: s.text, size: buf.length, binary: isBinary, truncated: s.truncated };
      if (s.utf8) e.utf8 = true;
      if (s.hex !== undefined) e.hex = s.hex;
      this.emit(e);
    });
    ws.on('ping', (d) => {
      if (mine()) this.emit({ kind: 'ping', dir: 'in', text: d.length ? this.incoming(d.toString('utf8')) : '', size: d.length });
    });
    ws.on('pong', (d) => {
      if (mine()) this.emit({ kind: 'pong', dir: 'in', text: d.length ? this.incoming(d.toString('utf8')) : '', size: d.length });
    });
    ws.on('close', (code, reason) => {
      if (!mine()) return;
      clearTimeout(this.connectTimer);
      const r = this.incoming(reason.toString('utf8'));
      this.emit({ kind: 'close', code, text: describeClose(code, r) });
      this.ws = undefined;
      this.setState('closed');
    });
    ws.on('error', (e) => {
      if (!mine()) return;
      this.err(friendlyWsError(e));
      if (ws.readyState === WebSocket.CLOSED) {
        clearTimeout(this.connectTimer);
        this.ws = undefined;
        this.setState('closed');
      }
    });
  }

  /**
   * Send a text message. Returns an error string when not connected. `mask` replaces the session
   * redactor for the sent text in the timeline (the editor masks only the secret variables the typed text used).
   */
  send(text: string, mask?: (s: string) => string): string | undefined {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return 'Not connected.';
    const size = Buffer.byteLength(text, 'utf8');
    ws.send(text, (e) => {
      if (e && this.ws === ws) this.err(`Send failed: ${e.message}`);
    });
    const t = size > MAX_SHOWN ? Buffer.from(text, 'utf8').subarray(0, MAX_SHOWN).toString('utf8') : text;
    this.emit({ kind: 'sent', dir: 'out', text: (mask ?? this.redactor.redact)(t), size, truncated: size > MAX_SHOWN });
    return undefined;
  }

  ping(): string | undefined {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return 'Not connected.';
    ws.ping();
    this.emit({ kind: 'ping', dir: 'out', text: '', size: 0 });
    return undefined;
  }

  /** Close gracefully; force-terminate if the server does not answer within 3 s. */
  close(code = 1000, reason = ''): void {
    const ws = this.ws;
    if (!ws) return;
    clearTimeout(this.connectTimer);
    if (ws.readyState === WebSocket.CONNECTING) {
      this.ws = undefined;
      ws.terminate();
      this.emit({ kind: 'info', text: 'Connection attempt cancelled.' });
      this.setState('closed');
      return;
    }
    if (ws.readyState === WebSocket.OPEN) {
      this.setState('closing');
      ws.close(code, reason);
      setTimeout(() => {
        if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
      }, 3000).unref();
    }
  }

  dispose(): void {
    const ws = this.ws;
    this.ws = undefined;
    clearTimeout(this.connectTimer);
    ws?.terminate();
  }
}

export function friendlyWsError(e: Error): string {
  const code = String((e as Error & { code?: string }).code ?? '').toUpperCase();
  const msg = e.message;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return `Could not find host (DNS lookup failed). Detail: ${msg}`;
  if (code === 'ECONNREFUSED') return `Connection refused. Is the server running on that port? Detail: ${msg}`;
  if (code === 'ECONNRESET') return `The connection was reset by the server. Detail: ${msg}`;
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/.test(code) || /certificate|self.signed/i.test(msg)) {
    return `TLS/certificate check failed: the server certificate is not trusted for this host. Verification stays on; for a test server you trust turn off "Verify TLS certificate" for this request only (Settings tab). Detail: ${msg}`;
  }
  if (/handshake has timed out/i.test(msg)) return `Connection timed out (opening handshake). Detail: ${msg}`;
  return msg;
}

const MASK = '\u2022\u2022\u2022\u2022\u2022\u2022';
/** Credential-bearing request headers: masked by name (Sec-WebSocket-Key is a random nonce and is shown). */
const SECRET_HEADER = /^(authorization|proxy-authorization|cookie|x-api-key|api-key|apikey|x-auth-token)$|token|secret|password|session|(?<!^sec-websocket-)key$/i;

/** A request header value for display: secrets masked by name (scheme word kept), everything redacted. */
export function maskRequestHeader(name: string, value: string, redact: (s: string) => string): string {
  if (!SECRET_HEADER.test(name)) return redact(value);
  if (/^cookie$/i.test(name)) return value.split(/;\s*/).map((c) => (c.includes('=') ? `${c.slice(0, c.indexOf('='))}=${MASK}` : MASK)).join('; ');
  const m = /^(Bearer|Basic|Digest|Token|AWS4-HMAC-SHA256)\s+/i.exec(value);
  return m ? `${m[1]} ${MASK}` : MASK;
}

/** "Handshake request" block: request line and the headers actually written by the client (masked). */
export function handshakeRequestText(req: Pick<ClientRequest, 'method' | 'path' | 'getHeaders'> | undefined, redact: (s: string) => string): string {
  if (!req) return 'Handshake request: not available';
  const lines = Object.entries(req.getHeaders()).map(([k, v]) => `${k}: ${maskRequestHeader(k, Array.isArray(v) ? v.join(', ') : String(v ?? ''), redact)}`);
  return `Handshake request\n${req.method} ${redact(req.path)} HTTP/1.1\n${lines.join('\n')}`;
}
