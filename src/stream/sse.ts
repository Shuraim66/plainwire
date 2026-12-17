/**
 * Server-Sent Events (GET text/event-stream) for the request editor, with
 * Node's built-in fetch. User-initiated only. No automatic reconnect: the
 * server's retry hint is shown, and the user reconnects explicitly (each
 * connect passes the host gate again). Redirects follow the same rules as
 * HTTP sends (cross-origin hops drop auth and custom headers, no https->http).
 *
 * Every emitted string goes through the redactor. No vscode import.
 */
import { checkScheme, friendlyNetworkError, getInsecureDispatcher, proxyConfigured, proxyDispatcher, redirectHop } from '../http/send';
import { getProxyConfig, proxyFor } from '../http/proxy';
import { Redactor, StreamDisplay } from '../security/redact';
import { PreparedStream } from './prepare';
import { MAX_SHOWN, StreamState, TimelineEvent } from './websocket';

export interface SseMessage {
  event: string;
  data: string;
  id?: string;
  retry?: number;
}

/**
 * Incremental parser for the event-stream format (HTML spec 9.2.6). Feed it
 * decoded text chunks; it returns the events completed so far.
 */
export class SseParser {
  private buf = '';
  private data: string[] = [];
  private event = '';
  private id: string | undefined;
  private retry: number | undefined;
  private first = true;

  feed(chunk: string): SseMessage[] {
    if (this.first) {
      if (chunk.startsWith('﻿')) chunk = chunk.slice(1);
      if (chunk) this.first = false;
    }
    this.buf += chunk;
    const out: SseMessage[] = [];
    for (;;) {
      const m = /\r\n|\r|\n/.exec(this.buf);
      if (!m) break;
      // A lone trailing \r might be the first half of \r\n: wait for more.
      if (m[0] === '\r' && m.index === this.buf.length - 1) break;
      const line = this.buf.slice(0, m.index);
      this.buf = this.buf.slice(m.index + m[0].length);
      this.line(line, out);
    }
    if (this.buf.length > MAX_SHOWN * 4) {
      // A single unterminated line larger than 1 MB: drop it rather than grow forever.
      this.buf = '';
    }
    return out;
  }

  private line(line: string, out: SseMessage[]): void {
    if (line === '') {
      // Spec: no data field, no event. A retry-only block's value is shown on the next event.
      if (!this.data.length) {
        this.event = '';
        return;
      }
      {
        const msg: SseMessage = { event: this.event || 'message', data: this.data.join('\n') };
        if (this.id !== undefined) msg.id = this.id;
        if (this.retry !== undefined) msg.retry = this.retry;
        out.push(msg);
      }
      this.data = [];
      this.event = '';
      this.retry = undefined;
      return;
    }
    if (line.startsWith(':')) return; // comment / keep-alive
    const i = line.indexOf(':');
    const field = i < 0 ? line : line.slice(0, i);
    let value = i < 0 ? '' : line.slice(i + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    switch (field) {
      case 'data':
        this.data.push(value);
        break;
      case 'event':
        this.event = value;
        break;
      case 'id':
        if (!value.includes('\0')) this.id = value;
        break;
      case 'retry':
        if (/^\d+$/.test(value)) this.retry = Number(value);
        break;
    }
  }
}

export interface SseHandlers {
  onEvent(e: TimelineEvent): void;
  onState(s: StreamState, info?: { status?: number }): void;
}

export class SseSession {
  private ctrl: AbortController | undefined;
  private state: StreamState = 'closed';

  constructor(private readonly redactor: Redactor, private readonly h: SseHandlers, private readonly display: StreamDisplay = {}) {}

  /** Incoming text: as received in the user's panel (display.unmaskIncoming), masked otherwise. */
  private readonly incoming = (s: string): string => (this.display.unmaskIncoming ? s : this.redactor.redact(s));

  get current(): StreamState {
    return this.state;
  }

  private setState(s: StreamState, info?: { status?: number }): void {
    this.state = s;
    this.h.onState(s, info);
  }

  private emit(e: Omit<TimelineEvent, 'at'>): void {
    this.h.onEvent({ at: Date.now(), ...e });
  }

  /** Resolves when the stream ends (closed by either side or failed). */
  /** `checkHop` (MCP host gate): called with every URL before it is fetched, the first included; a returned string refuses that hop. */
  async connect(p: PreparedStream, maxRedirects = 10, followRedirects = true, checkHop?: (url: string) => string | undefined): Promise<void> {
    this.close();
    const redact = this.redactor.redact;
    const ctrl = new AbortController();
    this.ctrl = ctrl;
    const mine = () => this.ctrl === ctrl;
    this.setState('connecting');
    const timer = setTimeout(() => ctrl.abort(new Error(`Connection timed out after ${p.timeoutMs} ms (no response headers).`)), p.timeoutMs);
    let proxyAgent: { close?: () => Promise<void> } | undefined;
    try {
      let url = new URL(p.url);
      checkScheme(url);
      let headers = p.headers.slice();
      const extra: Record<string, unknown> = {};
      const pc = getProxyConfig();
      if (proxyConfigured(pc)) {
        proxyFor(url, pc); // malformed proxy URL: stop, never connect directly
        proxyAgent = await proxyDispatcher(pc!, p.verifyTls);
        extra.dispatcher = proxyAgent;
      } else if (!p.verifyTls) extra.dispatcher = await getInsecureDispatcher();
      let res: Response;
      for (let hop = 0; ; hop++) {
        const refused = checkHop?.(url.toString());
        if (refused) throw new Error(refused);
        res = await fetch(url, { method: 'GET', headers, redirect: 'manual', signal: ctrl.signal, ...extra } as RequestInit);
        const loc = res.headers.get('location');
        if (res.status < 300 || res.status > 399 || res.status === 304 || !loc || !followRedirects) break;
        if (hop >= maxRedirects) throw new Error(`Too many redirects (more than ${maxRedirects})`);
        await res.body?.cancel().catch(() => undefined);
        ({ url, headers } = redirectHop(url, loc, res.status, 'GET', headers, undefined));
        this.emit({ kind: 'info', text: `Redirect ${res.status} to ${redact(url.toString())}` });
      }
      clearTimeout(timer);
      const ct = res.headers.get('content-type') ?? '';
      if (res.status !== 200 || !/^text\/event-stream\b/i.test(ct)) {
        let body = '';
        try {
          body = (await res.text()).slice(0, 4096);
        } catch {
          /* ignore */
        }
        const why = res.status !== 200 ? `HTTP ${res.status} ${res.statusText}` : `HTTP 200 but Content-Type is "${ct || 'missing'}", not text/event-stream`;
        this.emit({ kind: 'error', text: redact(`Not an event stream: ${why}.${body ? `\n${body}` : ''}`) });
        if (mine()) this.setState('closed', { status: res.status });
        return;
      }
      const lines: string[] = [];
      res.headers.forEach((v, k) => lines.push(`${k}: ${this.incoming(v)}`));
      this.emit({ kind: 'open', text: `Connected to ${redact(url.toString())} (HTTP ${res.status})\n${lines.join('\n')}` });
      this.setState('open', { status: res.status });
      const parser = new SseParser();
      const dec = new TextDecoder();
      const reader = res.body!.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const m of parser.feed(dec.decode(value, { stream: true }))) {
          const size = Buffer.byteLength(m.data, 'utf8');
          const truncated = m.data.length > MAX_SHOWN;
          const e: Omit<TimelineEvent, 'at'> = { kind: 'event', dir: 'in', event: this.incoming(m.event), text: this.incoming(truncated ? m.data.slice(0, MAX_SHOWN) : m.data), size, truncated };
          if (m.id !== undefined) e.id = this.incoming(m.id);
          if (m.retry !== undefined) e.retry = m.retry;
          this.emit(e);
        }
      }
      if (mine()) {
        this.emit({ kind: 'close', text: 'Stream ended by the server. Not reconnecting automatically; press Connect to reconnect.' });
        this.ctrl = undefined;
        this.setState('closed');
      }
    } catch (e) {
      clearTimeout(timer);
      if (!mine()) return;
      const reason = ctrl.signal.aborted ? (ctrl.signal.reason instanceof Error ? ctrl.signal.reason.message : 'Disconnected') : friendlyNetworkError(e as Error);
      if (reason === 'Disconnected') this.emit({ kind: 'close', text: 'Disconnected.' });
      else this.emit({ kind: 'error', text: redact(reason) });
      this.ctrl = undefined;
      this.setState('closed');
    } finally {
      void proxyAgent?.close?.().catch(() => undefined);
    }
  }

  close(): void {
    const c = this.ctrl;
    if (!c) return;
    c.abort(new Error('Disconnected'));
  }

  dispose(): void {
    this.close();
    this.ctrl = undefined;
  }
}
