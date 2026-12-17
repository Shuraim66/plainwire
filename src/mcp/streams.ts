/**
 * MCP streaming sessions: WebSocket, SSE, Socket.IO and gRPC (unary, server-,
 * client- and bidi-streaming) opened from saved requests and driven by
 * open_stream / stream_send / stream_read / stream_close / list_streams.
 *
 * Reuses the editor's stream engines (WsSession, SseSession, SioSession,
 * GrpcSession) and prepareStream. Security, enforced here:
 * - Only saved requests inside the requests folder (the caller resolves the path).
 * - Host gate: the prepared URL (after {{vars}} and auth) is checked before
 *   connecting; SSE checks every redirect hop; the OAuth2 token request goes
 *   through the gated sender. WebSocket / Socket.IO never follow redirects;
 *   gRPC has none. No tool can change the allowlist.
 * - Secrets: every event is redacted when stored, and the caller redacts the
 *   final serialized result again. Hexdumps are never returned.
 * - Limits: max sessions, events kept per session (oldest dropped, counted),
 *   text per event, wait per read, idle expiry and a hard lifetime.
 * No vscode import.
 */
import { randomBytes } from 'node:crypto';
import type { ApiRequest } from '../model/schema';
import { listVariables, looksSecret, substitute, VarMap } from '../model/variables';
import { Redactor } from '../security/redact';
import { Sender } from '../http/send';
import { makeFileReader } from '../http/files';
import { TokenCache } from '../auth/oauth2';
import { prepareStream, PreparedStream, registerStreamSecrets } from '../stream/prepare';
import { StreamState, TimelineEvent, WsSession } from '../stream/websocket';
import { SseSession } from '../stream/sse';
import type { SioSession } from '../stream/socketio';
import type { GrpcSession } from '../grpc/session';

export interface StreamLimits {
  maxSessions: number;
  /** Events kept per session; older ones are dropped (and counted). */
  maxEvents: number;
  /** Characters of text kept per event. */
  maxEventText: number;
  /** Longest wait a single read / open may block for. */
  maxWaitMs: number;
  /** A session nobody touched for this long is closed and forgotten. */
  idleMs: number;
  /** A session is closed after this long regardless of activity. */
  maxLifetimeMs: number;
  /** Largest message accepted by stream_send. */
  maxSendBytes: number;
}

export const DEFAULT_STREAM_LIMITS: StreamLimits = {
  maxSessions: 8,
  maxEvents: 500,
  maxEventText: 8 * 1024,
  maxWaitMs: 30_000,
  idleMs: 5 * 60_000,
  maxLifetimeMs: 30 * 60_000,
  maxSendBytes: 1024 * 1024,
};

/** What the manager needs from PlainwireTools. */
export interface StreamHost {
  redactor: Redactor;
  root: string;
  timeoutMs: number;
  hostAllowed(url: string): { ok: true } | { ok: false; reason: string };
  gatedSender(): Sender;
  tokenCache: TokenCache;
}

export class StreamError extends Error {}

type Protocol = 'websocket' | 'sse' | 'socketio' | 'grpc';

interface StoredEvent {
  seq: number;
  at: string;
  kind: TimelineEvent['kind'];
  dir?: 'in' | 'out';
  event?: string;
  id?: string;
  code?: number;
  size?: number;
  binary?: boolean;
  truncated?: boolean;
  text: string;
}

interface Session {
  id: string;
  protocol: Protocol;
  path: string;
  /** Redacted target URL. */
  target: string;
  state: StreamState;
  /** All events ever stored (seq of the last one). */
  seq: number;
  events: StoredEvent[];
  dropped: number;
  /** Next seq a read without `after` starts from. */
  cursor: number;
  created: number;
  lastUsed: number;
  closedReason?: string;
  maps: VarMap[];
  req: ApiRequest;
  ws?: WsSession;
  sse?: SseSession;
  sio?: SioSession;
  grpc?: GrpcSession;
  grpcClientStreaming?: boolean;
  waiters: Set<() => void>;
  lifetime?: NodeJS.Timeout;
}

const isProtocol = (p: unknown): p is Protocol => p === 'websocket' || p === 'sse' || p === 'socketio' || p === 'grpc';
const clampInt = (v: unknown, lo: number, hi: number, dflt: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, Math.floor(v))) : dflt);

export class StreamManager {
  private sessions = new Map<string, Session>();
  private sweeper: NodeJS.Timeout | undefined;
  readonly limits: StreamLimits;

  constructor(private host: StreamHost, limits?: Partial<StreamLimits>) {
    this.limits = { ...DEFAULT_STREAM_LIMITS, ...limits };
  }

  // ---------- bookkeeping ----------

  private push(s: Session, e: TimelineEvent): void {
    const red = this.host.redactor.redact;
    let text = red(e.text ?? '');
    let truncated = e.truncated || undefined;
    if (text.length > this.limits.maxEventText) {
      text = text.slice(0, this.limits.maxEventText);
      truncated = true;
    }
    const ev: StoredEvent = { seq: ++s.seq, at: new Date(e.at).toISOString(), kind: e.kind, text };
    if (e.dir) ev.dir = e.dir;
    if (e.event !== undefined) ev.event = red(e.event);
    if (e.id !== undefined) ev.id = red(e.id);
    if (e.code !== undefined) ev.code = e.code;
    if (e.size !== undefined) ev.size = e.size;
    if (e.binary) ev.binary = true;
    if (truncated) ev.truncated = true;
    s.events.push(ev);
    while (s.events.length > this.limits.maxEvents) {
      s.events.shift();
      s.dropped++;
    }
    this.wake(s);
  }

  private wake(s: Session): void {
    for (const w of [...s.waiters]) w();
  }

  private setState(s: Session, st: StreamState): void {
    s.state = st;
    if (st === 'closed') clearTimeout(s.lifetime);
    this.wake(s);
  }

  private handlers(s: Session) {
    return {
      onEvent: (e: TimelineEvent) => {
        if (this.sessions.get(s.id) === s) this.push(s, e);
      },
      onState: (st: StreamState) => {
        if (this.sessions.get(s.id) === s) this.setState(s, st);
      },
    };
  }

  private get(id: unknown): Session {
    if (typeof id !== 'string' || !id) throw new StreamError('sessionId is required (from open_stream or list_streams).');
    this.sweep();
    const s = this.sessions.get(id);
    if (!s) throw new StreamError(`Unknown or expired stream session "${id}". Sessions expire after ${Math.round(this.limits.idleMs / 1000)} s without a stream tool call.`);
    s.lastUsed = Date.now();
    return s;
  }

  /** Close idle sessions (and forget them). */
  sweep(now = Date.now()): void {
    for (const s of [...this.sessions.values()]) {
      if (now - s.lastUsed >= this.limits.idleMs) this.drop(s, 'idle');
    }
  }

  private startSweeper(): void {
    if (this.sweeper) return;
    this.sweeper = setInterval(() => {
      this.sweep();
      if (!this.sessions.size) {
        clearInterval(this.sweeper);
        this.sweeper = undefined;
      }
    }, Math.max(1000, Math.min(30_000, this.limits.idleMs / 2)));
    this.sweeper.unref();
  }

  /** Stop the connection (graceful where the engine supports it). */
  private stop(s: Session): void {
    clearTimeout(s.lifetime);
    try {
      if (s.ws) s.ws.close(1000, '');
      else if (s.sse) s.sse.close();
      else if (s.sio) s.sio.close();
      else if (s.grpc) {
        s.grpc.cancel();
        setTimeout(() => s.grpc?.dispose(), 1000).unref();
      }
    } catch {
      /* already gone */
    }
  }

  private drop(s: Session, why: 'idle' | 'closed' | 'shutdown'): void {
    if (why === 'shutdown') {
      s.ws?.dispose();
      s.sse?.dispose();
      s.sio?.dispose();
      s.grpc?.dispose();
    } else this.stop(s);
    clearTimeout(s.lifetime);
    this.sessions.delete(s.id);
    this.wake(s);
  }

  /** Close everything (server shutting down). */
  disposeAll(): void {
    for (const s of [...this.sessions.values()]) this.drop(s, 'shutdown');
    clearInterval(this.sweeper);
    this.sweeper = undefined;
  }

  get size(): number {
    return this.sessions.size;
  }

  private waitFor(s: Session, ms: number, done: () => boolean): Promise<void> {
    if (ms <= 0 || done()) return Promise.resolve();
    return new Promise((ok) => {
      const finish = () => {
        clearTimeout(t);
        s.waiters.delete(check);
        ok();
      };
      const check = () => {
        if (done() || !this.sessions.has(s.id)) finish();
      };
      const t = setTimeout(finish, ms);
      s.waiters.add(check);
    });
  }

  private summary(s: Session) {
    return {
      sessionId: s.id, protocol: s.protocol, path: s.path, target: s.target, state: s.state,
      events: s.seq, unread: Math.max(0, s.seq - s.cursor), dropped: s.dropped,
      ageSeconds: Math.round((Date.now() - s.created) / 1000),
      idleExpiresInSeconds: Math.max(0, Math.round((s.lastUsed + this.limits.idleMs - Date.now()) / 1000)),
      ...(s.grpcClientStreaming ? { clientStream: true } : {}),
    };
  }

  private take(s: Session, after: number | undefined, max: number) {
    // A cursor past the last event (stale or made up) is clamped to the last
    // event, and never moves the session cursor: unread events are not skipped.
    const requested = after ?? s.cursor;
    const outOfRange = requested > s.seq;
    const from = Math.min(requested, s.seq);
    const oldest = s.events.length ? s.events[0].seq : s.seq + 1;
    const out = s.events.filter((e) => e.seq > from).slice(0, max);
    const next = out.length ? out[out.length - 1].seq : from;
    if (next > s.cursor && !outOfRange) s.cursor = next;
    return {
      events: out,
      nextCursor: next,
      more: s.events.some((e) => e.seq > next),
      // Events between the requested cursor and the oldest one still kept were dropped (cap).
      missed: Math.max(0, oldest - from - 1),
      ...(outOfRange ? { cursorClamped: { requested, lastSeq: s.seq, unread: Math.max(0, s.seq - s.cursor), hint: `after ${requested} is past the last event (${s.seq}); read without "after" for unread events.` } } : {}),
    };
  }

  // ---------- tools ----------

  list() {
    this.sweep();
    return { sessions: [...this.sessions.values()].map((s) => this.summary(s)), limits: this.limitsOut() };
  }

  private limitsOut() {
    const l = this.limits;
    return { maxSessions: l.maxSessions, maxEventsKept: l.maxEvents, maxEventTextChars: l.maxEventText, maxWaitMs: l.maxWaitMs, idleExpirySeconds: l.idleMs / 1000, maxLifetimeSeconds: l.maxLifetimeMs / 1000, maxSendBytes: l.maxSendBytes };
  }

  /**
   * Open a session for a saved streaming request. `req` is already resolved
   * (folder settings) and confined to the requests folder by the caller.
   */
  async open(relPath: string, req: ApiRequest, maps: VarMap[], args: { waitMs?: unknown; message?: unknown }) {
    const protocol = req.protocol;
    if (!isProtocol(protocol)) throw new StreamError('open_stream is for websocket, sse, socketio and grpc requests; use run_request for HTTP / GraphQL.');
    this.sweep();
    if (this.sessions.size >= this.limits.maxSessions) {
      // Make room by forgetting the oldest session that has already closed.
      const closed = [...this.sessions.values()].filter((x) => x.state === 'closed').sort((a, b) => a.lastUsed - b.lastUsed)[0];
      if (closed) this.drop(closed, 'closed');
      else throw new StreamError(`Too many open stream sessions (max ${this.limits.maxSessions}). Close one with stream_close first.`);
    }
    const red = this.host.redactor;
    let grpcMessage: Record<string, unknown> | undefined;
    if (protocol === 'grpc') grpcMessage = this.grpcMessage(req, maps, args.message);
    else if (args.message !== undefined) throw new StreamError('message is only used when opening a gRPC request (its first request message). Use stream_send for other protocols.');

    const readFile = req.settings?.clientCert ? makeFileReader(this.host.root, () => false) : undefined;
    const prep = await prepareStream(req, maps, { timeoutMs: this.host.timeoutMs, allowUnresolved: false, redactor: red, cache: this.host.tokenCache, send: this.host.gatedSender(), readFile });
    if (!prep.ok) throw new StreamError(`Not connected: ${prep.error}`);
    const p = prep.value;
    const gate = this.host.hostAllowed(p.url);
    if (!gate.ok) throw new StreamError(`Refused (host gate), not connected: ${gate.reason}`);

    const now = Date.now();
    const s: Session = {
      id: 'pws_' + randomBytes(12).toString('base64url'),
      protocol, path: relPath, target: red.redact(p.url), state: 'connecting',
      seq: 0, events: [], dropped: 0, cursor: 0, created: now, lastUsed: now,
      maps, req, waiters: new Set(),
    };
    this.sessions.set(s.id, s);
    this.startSweeper();
    s.lifetime = setTimeout(() => {
      if (this.sessions.get(s.id) !== s || s.state === 'closed') return;
      this.push(s, { at: Date.now(), kind: 'info', text: `Session lifetime limit (${this.limits.maxLifetimeMs / 1000} s) reached; closing.` });
      s.closedReason = 'lifetime limit';
      this.stop(s);
    }, this.limits.maxLifetimeMs);
    s.lifetime.unref();
    if (!p.verifyTls) this.push(s, { at: Date.now(), kind: 'error', text: 'TLS certificate verification is OFF for this request (settings.verifySsl: false).' });

    const h = this.handlers(s);
    try {
      if (protocol === 'websocket') {
        s.ws = new WsSession(red, h);
        s.ws.connect(p);
      } else if (protocol === 'sse') {
        s.sse = new SseSession(red, h);
        const st = req.settings ?? {};
        void s.sse.connect(p, st.maxRedirects ?? 10, st.followRedirects !== false, (url) => {
          const g = this.host.hostAllowed(url);
          return g.ok ? undefined : `Refused (host gate), not connected: ${g.reason}`;
        });
      } else if (protocol === 'socketio') {
        const { SioSession: Sio } = await import('../stream/socketio');
        s.sio = new Sio(red, h);
        s.sio.connect(p, req.socketio);
      } else {
        await this.grpcStart(s, p, grpcMessage!);
      }
    } catch (e) {
      this.sessions.delete(s.id);
      clearTimeout(s.lifetime);
      throw e instanceof StreamError ? e : new StreamError(`Not connected: ${(e as Error).message}`);
    }
    const waitMs = clampInt(args.waitMs, 0, this.limits.maxWaitMs, Math.min(5000, this.limits.maxWaitMs));
    await this.waitFor(s, waitMs, () => s.state !== 'connecting');
    s.lastUsed = Date.now();
    return { ...this.summary(s), ...this.take(s, undefined, 100), hint: this.hint(s) };
  }

  private hint(s: Session): string {
    if (s.state === 'closed') return 'The stream is closed. Read any remaining events with stream_read, then stream_close.';
    if (s.protocol === 'sse') return 'SSE is receive-only: use stream_read (waitMs to wait for events); stream_close when done.';
    if (s.protocol === 'grpc') return s.grpcClientStreaming ? 'Send more request messages with stream_send { message }, half-close with stream_send { end: true }, read responses with stream_read.' : 'Read responses with stream_read; stream_close cancels the call.';
    return 'Send with stream_send, read with stream_read (waitMs to wait), close with stream_close.';
  }

  /**
   * Agent-written text may not pull secrets into an outgoing message: a
   * secret-looking variable, or one whose value is a registered secret (every
   * .env value), is refused. Saved request bodies are not affected.
   */
  private refuseSecretVars(text: string, maps: VarMap[]): void {
    const bad = listVariables(text).filter((name) => {
      if (looksSecret(name)) return true;
      const m = maps.find((x) => Object.prototype.hasOwnProperty.call(x, name));
      const v = m?.[name];
      return typeof v === 'string' && v !== '' && this.host.redactor.redact(v) !== v;
    });
    if (bad.length) throw new StreamError(`Not sent: ${bad.map((v) => `{{${v}}}`).join(', ')} ${bad.length > 1 ? 'are secrets' : 'is a secret'}; secret variables cannot be used in messages written through MCP (only in saved requests).`);
  }

  private grpcMessage(req: ApiRequest, maps: VarMap[], override: unknown): Record<string, unknown> {
    let raw: string;
    if (override === undefined) raw = req.body.type === 'json' ? (req.body.content ?? '').trim() || '{}' : '{}';
    else if (typeof override === 'string') raw = override;
    else if (override && typeof override === 'object' && !Array.isArray(override)) raw = JSON.stringify(override);
    else throw new StreamError('gRPC message must be a JSON object (or a JSON object string); arrays are not request messages.');
    if (Buffer.byteLength(raw) > this.limits.maxSendBytes) throw new StreamError(`message is larger than ${this.limits.maxSendBytes} bytes.`);
    if (override !== undefined) this.refuseSecretVars(raw, maps);
    const sub = substitute(raw, ...maps);
    if (sub.missing.length) throw new StreamError(`Not sent: unresolved ${sub.missing.map((v) => `{{${v}}}`).join(', ')} in the message.`);
    registerStreamSecrets({ ...req, body: { type: 'text', content: raw } }, maps, [], this.host.redactor);
    let v: unknown;
    try {
      v = JSON.parse(sub.text);
    } catch (e) {
      throw new StreamError(`Not sent: the message is not valid JSON (${(e as Error).message}).`);
    }
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new StreamError('Not sent: the message must be a JSON object.');
    return v as Record<string, unknown>;
  }

  private async grpcStart(s: Session, p: PreparedStream, message: Record<string, unknown>): Promise<void> {
    const g = s.req.grpc;
    if (!g?.service || !g.method) throw new StreamError('The gRPC request has no service / method set.');
    const lib = await import('../grpc/session');
    const t = lib.parseGrpcUrl(p.url);
    if (!t.ok) throw new StreamError(t.error);
    if (p.tls && !t.value.tls) throw new StreamError('A client certificate (mTLS) needs a grpcs:// URL.');
    const warn = (m: string) => this.push(s, { at: Date.now(), kind: 'info', text: `warning: ${m}` });
    const creds = lib.credentialsFor(t.value, p.verifyTls, p.tls);
    const md = lib.buildMetadata(p.headers, warn);
    let root;
    if (g.protoFiles?.length) {
      const r = lib.loadProtoFiles(this.host.root, g);
      if (!r.ok) throw new StreamError(r.error);
      root = r.root;
    } else {
      const r = await lib.reflect(t.value, creds, md, p.timeoutMs, g.service);
      if (!r.ok) throw new StreamError(r.error);
      root = r.root;
    }
    if (!root) throw new StreamError('No schema: server reflection returned nothing for this service; add .proto files to the request.');
    const m = lib.findMethod(root, g.service, g.method);
    if (!m.ok) throw new StreamError(m.error);
    for (const w of lib.validateMessage(m.value.requestType, message)) warn(w);
    s.grpcClientStreaming = m.value.clientStreaming;
    s.grpc = new lib.GrpcSession(this.host.redactor, this.handlers(s));
    s.grpc.start(t.value, creds, m.value, message, md, p.timeoutMs, g.compression);
    // start() reports an encode failure as an error event without opening.
    if (s.state === 'connecting' && !s.events.some((e) => e.kind === 'open')) this.setState(s, 'closed');
  }

  async send(args: { sessionId?: unknown; message?: unknown; event?: unknown; json?: unknown; end?: unknown }) {
    const s = this.get(args.sessionId);
    const before = s.seq;
    // `json` may carry the message itself (object / array), as an alternative to `message`.
    let jsonFlag: boolean | undefined;
    if (args.json !== undefined && args.json !== null && typeof args.json === 'object') {
      if (args.message !== undefined) throw new StreamError('Pass either message or a json object/array, not both.');
      args = { ...args, message: args.json };
      jsonFlag = true;
    } else if (args.json !== undefined && typeof args.json !== 'boolean') {
      throw new StreamError('json must be a boolean (Socket.IO: parse message as JSON) or the message as a JSON object/array.');
    } else jsonFlag = args.json as boolean | undefined;
    if (args.message !== undefined && typeof args.message !== 'string' && (args.message === null || typeof args.message !== 'object')) {
      throw new StreamError('message must be a string, a JSON object or a JSON array.');
    }
    if (s.protocol === 'sse') throw new StreamError('SSE streams are receive-only; nothing can be sent.');
    if (s.state !== 'open') throw new StreamError(`Not sent: the stream is ${s.state}.`);
    if (s.protocol === 'grpc') {
      if (!s.grpcClientStreaming) throw new StreamError('This gRPC method is not client- or bidi-streaming; its only request message was sent by open_stream.');
      if (args.message === undefined && args.end !== true) throw new StreamError('message (a JSON object) or end: true is required.');
      if (args.message !== undefined) {
        const msg = this.grpcMessage(s.req, s.maps, args.message);
        const err = s.grpc!.write(msg);
        if (err) throw new StreamError(err);
      }
      if (args.end === true) {
        const err = s.grpc!.end();
        if (err) throw new StreamError(err);
      }
    } else {
      if (args.end !== undefined) throw new StreamError('end is only for gRPC client / bidi streams.');
      let text: string;
      const structured = args.message !== undefined && typeof args.message === 'object';
      if (typeof args.message === 'string') text = args.message;
      else if (structured) text = JSON.stringify(args.message);
      else if (args.message === undefined && s.protocol === 'socketio') text = '';
      else throw new StreamError('message (a string) is required.');
      if (Buffer.byteLength(text) > this.limits.maxSendBytes) throw new StreamError(`message is larger than ${this.limits.maxSendBytes} bytes.`);
      const evName0 = typeof args.event === 'string' ? args.event : '';
      this.refuseSecretVars(text + ' ' + evName0, s.maps);
      const r = substitute(text, ...s.maps);
      const evName = s.protocol === 'socketio' ? (typeof args.event === 'string' && args.event ? args.event : s.req.socketio?.event ?? 'message') : '';
      const ev = substitute(evName, ...s.maps);
      const missing = [...new Set([...ev.missing, ...r.missing])];
      if (missing.length) throw new StreamError(`Not sent: unresolved ${missing.map((v) => `{{${v}}}`).join(', ')}.`);
      // Secret-looking variables used in the message are masked in every event.
      registerStreamSecrets({ ...s.req, body: { type: 'text', content: text + ' ' + evName } }, s.maps, [], this.host.redactor);
      if (s.protocol === 'websocket') {
        if (args.event !== undefined || typeof args.json === 'boolean') throw new StreamError('event and json: true/false are only for Socket.IO (pass an object as message, or json: {...}, to send JSON text).');
        const err = s.ws!.send(r.text);
        if (err) throw new StreamError(err);
      } else {
        const { checkEventName, emitPayload } = await import('../stream/socketio');
        const bad = checkEventName(ev.text);
        if (bad) throw new StreamError(bad);
        const json = jsonFlag === undefined ? structured : jsonFlag;
        const payload = r.text === '' && args.message === undefined ? { ok: true as const, value: undefined } : emitPayload(r.text, json);
        if (!payload.ok) throw new StreamError(payload.error);
        const err = s.sio!.emit(ev.text, payload.value);
        if (err) throw new StreamError(err);
      }
    }
    return { sessionId: s.id, state: s.state, sent: true, events: s.events.filter((e) => e.seq > before && e.dir === 'out'), hint: 'Read replies with stream_read.' };
  }

  async read(args: { sessionId?: unknown; after?: unknown; waitMs?: unknown; max?: unknown }) {
    const s = this.get(args.sessionId);
    const after = args.after === undefined ? undefined : clampInt(args.after, 0, Number.MAX_SAFE_INTEGER, 0);
    // Out-of-range cursor: wait for anything newer than the last event, not for seq to reach it.
    const from = Math.min(after ?? s.cursor, s.seq);
    const waitMs = clampInt(args.waitMs, 0, this.limits.maxWaitMs, 0);
    await this.waitFor(s, waitMs, () => s.seq > from || s.state === 'closed');
    s.lastUsed = Date.now();
    const max = clampInt(args.max, 1, this.limits.maxEvents, 100);
    return { ...this.summary(s), ...this.take(s, after, max), ...(s.closedReason ? { closedReason: s.closedReason } : {}) };
  }

  async close(args: { sessionId?: unknown }) {
    const s = this.get(args.sessionId);
    const wasOpen = s.state !== 'closed';
    this.stop(s);
    // Give a graceful close a moment to report its close event.
    if (wasOpen) await this.waitFor(s, 500, () => s.state === 'closed');
    const unread = Math.max(0, s.seq - s.cursor);
    const rest = this.take(s, undefined, this.limits.maxEvents);
    this.sessions.delete(s.id);
    this.wake(s);
    return { sessionId: s.id, closed: true, wasOpen, unread, unreadEvents: rest.events, ...(rest.more ? { unreadTruncated: unread - rest.events.length } : {}), dropped: s.dropped };
  }
}
