/**
 * GraphQL subscriptions over WebSocket, graphql-transport-ws protocol (the
 * "graphql-ws" library; subprotocol "graphql-transport-ws"). Built on
 * WsSession, so the handshake, TLS, no-redirect, size caps and redaction
 * are the same as plain WebSocket requests.
 * Not supported: the legacy subscriptions-transport-ws protocol
 * (subprotocol "graphql-ws", Apollo's old transport).
 */
import type { Redactor, StreamDisplay } from '../security/redact';
import type { PreparedStream } from './prepare';
import { WsSession, WsHandlers, TimelineEvent } from './websocket';

export const GQL_WS_SUBPROTOCOL = 'graphql-transport-ws';
const SUB_ID = '1';

export interface GqlOperation { query: string; variables?: Record<string, unknown>; operationName?: string }

export class GqlWsSession {
  private ws: WsSession;
  private op: GqlOperation | undefined;
  private acked = false;

  constructor(redactor: Redactor, private readonly h: WsHandlers, display: StreamDisplay = {}) {
    this.ws = new WsSession(redactor, {
      onEvent: (e) => this.onInner(e),
      onState: (s, info) => {
        if (s === 'open') this.ws.send(JSON.stringify({ type: 'connection_init', payload: {} }));
        if (s === 'closed') this.acked = false;
        this.h.onState(s, info);
      },
    }, display);
  }

  get current() { return this.ws.current; }

  start(p: PreparedStream, op: GqlOperation): void {
    this.op = op;
    this.acked = false;
    this.ws.connect({ ...p, subprotocols: [GQL_WS_SUBPROTOCOL] });
  }

  /** Unsubscribe (complete) and close the socket. */
  stop(): void {
    if (this.acked && this.ws.current === 'open') this.ws.send(JSON.stringify({ id: SUB_ID, type: 'complete' }));
    this.ws.close(1000, '');
  }

  dispose(): void { this.ws.dispose(); }

  private emit(e: Omit<TimelineEvent, 'at'>): void { this.h.onEvent({ at: Date.now(), ...e }); }

  private onInner(e: TimelineEvent): void {
    if (e.kind !== 'received' || e.binary || e.truncated) { this.h.onEvent(e); return; }
    let m: { type?: string; id?: string; payload?: unknown };
    try { m = JSON.parse(e.text); } catch { this.h.onEvent(e); return; }
    switch (m.type) {
      case 'connection_ack':
        this.acked = true;
        this.emit({ kind: 'info', text: 'connection_ack: subscribing' });
        if (this.op) this.ws.send(JSON.stringify({ id: SUB_ID, type: 'subscribe', payload: this.op }));
        return;
      case 'ping':
        this.ws.send(JSON.stringify({ type: 'pong' }));
        return;
      case 'pong':
        return;
      case 'next':
        this.emit({ kind: 'received', dir: 'in', text: JSON.stringify(m.payload, null, 2), size: e.size });
        return;
      case 'error': {
        const errs = Array.isArray(m.payload) ? m.payload : [m.payload];
        this.emit({ kind: 'error', text: 'Subscription error: ' + errs.map((x) => (x && typeof x === 'object' && 'message' in x ? String((x as { message: unknown }).message) : JSON.stringify(x))).join('; ') });
        return;
      }
      case 'complete':
        this.emit({ kind: 'info', text: 'Subscription completed by the server.' });
        this.ws.close(1000, '');
        return;
      default:
        this.h.onEvent(e);
    }
  }
}

/** The subscription operation in a document, if any (for the Subscribe button). */
export function hasSubscription(query: string): boolean {
  return /(^|[\s}])subscription\b/.test(query.replace(/#[^\n]*/g, ''));
}
