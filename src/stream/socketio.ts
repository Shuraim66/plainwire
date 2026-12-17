/**
 * Socket.IO connection for the request editor, on top of the maintained
 * socket.io-client library (MIT). WebSocket transport only (no HTTP
 * long-polling), no automatic reconnection, one connection per panel.
 *
 * Every string emitted goes through the redactor first. No vscode import.
 */
import { io, Socket } from 'socket.io-client';
import { Redactor, StreamDisplay } from '../security/redact';
import { PreparedStream } from './prepare';
import { MAX_PAYLOAD, MAX_SHOWN, StreamState, TimelineEvent, WsHandlers } from './websocket';
import { SIO_RESERVED_EVENTS, SocketIoOptions } from '../model/schema';

export const DEFAULT_SIO_PATH = '/socket.io';
export const DEFAULT_SIO_EVENT = 'message';

export interface SioTarget {
  /** Origin to connect to, http(s)://host[:port]. */
  origin: string;
  /** Namespace from the URL path, "/" by default. */
  namespace: string;
  /** Query string from the URL (sent in the handshake). */
  query: Record<string, string>;
  path: string;
}

/** Split a resolved Socket.IO URL into origin + namespace. ws(s) is accepted as http(s). */
export function parseSioUrl(url: string, opts?: SocketIoOptions): { ok: true; value: SioTarget } | { ok: false; error: string } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, error: 'Invalid URL.' };
  }
  const scheme = { 'http:': 'http:', 'https:': 'https:', 'ws:': 'http:', 'wss:': 'https:' }[u.protocol];
  if (!scheme) return { ok: false, error: `Unsupported URL scheme "${u.protocol}" for a Socket.IO request - use http(s):// or ws(s)://.` };
  if (u.username || u.password) return { ok: false, error: 'Credentials in a Socket.IO URL are not supported; use the Auth tab or headers.' };
  const query: Record<string, string> = {};
  for (const [k, v] of u.searchParams) query[k] = v;
  const ns = u.pathname && u.pathname !== '/' ? decodeURIComponent(u.pathname).replace(/\/+$/, '') : '/';
  return { ok: true, value: { origin: `${scheme}//${u.host}`, namespace: ns || '/', query, path: opts?.path || DEFAULT_SIO_PATH } };
}

/** Render emit/event arguments for the timeline. */
export function showArgs(args: unknown[], redact: (s: string) => string): { text: string; size: number; truncated: boolean; binary: boolean } {
  let binary = false;
  const parts = args.map((a) => {
    if (a instanceof ArrayBuffer || ArrayBuffer.isView(a)) {
      binary = true;
      const n = a instanceof ArrayBuffer ? a.byteLength : (a as ArrayBufferView).byteLength;
      return `[binary ${n} bytes]`;
    }
    if (typeof a === 'string') return JSON.stringify(a);
    try {
      return JSON.stringify(a) ?? String(a);
    } catch {
      return String(a);
    }
  });
  const full = parts.join(', ');
  const size = Buffer.byteLength(full, 'utf8');
  const truncated = size > MAX_SHOWN;
  const text = truncated ? Buffer.from(full, 'utf8').subarray(0, MAX_SHOWN).toString('utf8') : full;
  return { text: redact(text), size, truncated, binary };
}

/** Parse the emit draft: JSON mode sends the parsed value, text mode the string. */
export function emitPayload(text: string, json: boolean): { ok: true; value: unknown } | { ok: false; error: string } {
  if (!json) return { ok: true, value: text };
  if (!text.trim()) return { ok: true, value: undefined };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch (e) {
    return { ok: false, error: `Not sent: the message is not valid JSON (${(e as Error).message}).` };
  }
}

export function checkEventName(ev: string): string | undefined {
  if (!ev || ev.length > 200 || /[\0\r\n]/.test(ev)) return 'Event name must be 1-200 characters on one line.';
  if (SIO_RESERVED_EVENTS.includes(ev)) return `"${ev}" is reserved by Socket.IO and cannot be emitted.`;
  return undefined;
}

export class SioSession {
  private sock: Socket | undefined;
  private state: StreamState = 'closed';
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly redactor: Redactor, private readonly h: WsHandlers, private readonly display: StreamDisplay = {}) {}

  /** Incoming text: as received in the user's panel (display.unmaskIncoming), masked otherwise. */
  private readonly incoming = (s: string): string => (this.display.unmaskIncoming ? s : this.redactor.redact(s));

  get current(): StreamState {
    return this.state;
  }

  private setState(s: StreamState): void {
    this.state = s;
    this.h.onState(s);
  }

  private ev(e: Omit<TimelineEvent, 'at'>): void {
    this.h.onEvent({ at: Date.now(), ...e });
  }

  private err(msg: string): void {
    this.ev({ kind: 'error', text: this.redactor.redact(msg) });
  }

  connect(p: PreparedStream, opts?: SocketIoOptions): void {
    this.dispose();
    const redact = this.redactor.redact;
    const t = parseSioUrl(p.url, opts);
    if (!t.ok) {
      this.err(t.error);
      this.setState('closed');
      return;
    }
    const headers: Record<string, string> = {};
    for (const [k, v] of p.headers) {
      if (/^(sec-websocket-[a-z]+|connection|upgrade|host)$/i.test(k)) continue;
      headers[k] = headers[k] !== undefined ? `${headers[k]}, ${v}` : v;
    }
    this.setState('connecting');
    const url = t.value.origin + (t.value.namespace === '/' ? '' : t.value.namespace);
    let sock: Socket;
    try {
      sock = io(url, {
        path: t.value.path,
        query: t.value.query,
        transports: ['websocket'],
        upgrade: false,
        reconnection: false,
        forceNew: true,
        multiplex: false,
        timeout: p.timeoutMs,
        extraHeaders: headers,
        rejectUnauthorized: p.verifyTls,
        // Passed through to the ws client: same limits as plain WebSocket requests.
        perMessageDeflate: false,
        maxPayload: MAX_PAYLOAD,
      } as Parameters<typeof io>[1]);
    } catch (e) {
      this.err(`Could not connect: ${(e as Error).message}`);
      this.setState('closed');
      return;
    }
    this.sock = sock;
    const mine = () => this.sock === sock;
    this.timer = setTimeout(() => {
      if (mine() && !sock.connected) {
        this.err(`Connection timed out after ${p.timeoutMs} ms.`);
        this.close();
      }
    }, p.timeoutMs + 100);
    sock.on('connect', () => {
      if (!mine()) return;
      clearTimeout(this.timer);
      this.ev({ kind: 'open', text: `Connected to ${redact(url)} (Socket.IO, namespace ${t.value.namespace}, path ${t.value.path}, id ${sock.id ?? '?'})` });
      this.setState('open');
    });
    sock.on('connect_error', (e: Error & { description?: unknown; context?: unknown }) => {
      if (!mine()) return;
      clearTimeout(this.timer);
      let detail = e.message;
      const d = e.description as { message?: string } | number | undefined;
      if (typeof d === 'object' && d?.message) detail += ` (${d.message})`;
      else if (typeof d === 'number') detail += ` (HTTP ${d})`;
      this.err(`Socket.IO connect failed: ${detail}`);
      sock.close();
      this.sock = undefined;
      this.setState('closed');
    });
    sock.on('disconnect', (reason: string) => {
      if (!mine()) return;
      clearTimeout(this.timer);
      this.ev({ kind: 'close', text: `Disconnected: ${this.incoming(reason)}` });
      this.sock = undefined;
      this.setState('closed');
    });
    sock.onAny((event: string, ...args: unknown[]) => {
      if (!mine()) return;
      const s = showArgs(args, this.incoming);
      this.ev({ kind: 'received', dir: 'in', event: this.incoming(String(event)), text: s.text, size: s.size, truncated: s.truncated, binary: s.binary });
    });
  }

  /**
   * Emit an event. Returns an error string when it could not be sent. `mask` replaces the session
   * redactor for the sent event in the timeline (the editor masks only the secret variables the typed text used).
   */
  emit(event: string, payload: unknown, mask?: (s: string) => string): string | undefined {
    const sock = this.sock;
    if (!sock || !sock.connected) return 'Not connected.';
    const bad = checkEventName(event);
    if (bad) return bad;
    if (payload === undefined) sock.emit(event);
    else sock.emit(event, payload);
    const m = mask ?? this.redactor.redact;
    const s = showArgs(payload === undefined ? [] : [payload], m);
    this.ev({ kind: 'sent', dir: 'out', event: m(event), text: s.text, size: s.size, truncated: s.truncated });
    return undefined;
  }

  close(): void {
    const sock = this.sock;
    clearTimeout(this.timer);
    if (!sock) return;
    this.setState('closing');
    this.sock = undefined;
    sock.close();
    this.ev({ kind: 'close', text: 'Disconnected: closed by client' });
    this.setState('closed');
  }

  dispose(): void {
    clearTimeout(this.timer);
    const sock = this.sock;
    this.sock = undefined;
    if (sock) {
      sock.removeAllListeners();
      sock.offAny();
      sock.close();
    }
    this.state = 'closed';
  }
}
