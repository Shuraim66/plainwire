// GraphQL subscriptions (graphql-transport-ws) against a local WS GraphQL server.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { WebSocketServer } from 'ws';
import { GqlWsSession, hasSubscription, GQL_WS_SUBPROTOCOL } from '../src/stream/graphqlWs';
import { Redactor } from '../src/security/redact';
import type { TimelineEvent, StreamState } from '../src/stream/websocket';

let wss: WebSocketServer;
let url = '';
const seen: { protocol: string; msgs: any[] }[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any

beforeAll(async () => {
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1', handleProtocols: (ps) => (ps.has(GQL_WS_SUBPROTOCOL) ? GQL_WS_SUBPROTOCOL : false) });
  wss.on('connection', (ws) => {
    const rec = { protocol: ws.protocol, msgs: [] as any[] }; // eslint-disable-line @typescript-eslint/no-explicit-any
    seen.push(rec);
    let timer: NodeJS.Timeout | undefined;
    ws.on('message', (d) => {
      const m = JSON.parse(String(d));
      rec.msgs.push(m);
      if (m.type === 'connection_init') { ws.send(JSON.stringify({ type: 'ping' })); ws.send(JSON.stringify({ type: 'connection_ack' })); }
      if (m.type === 'subscribe') {
        if (/boom/.test(m.payload.query)) { ws.send(JSON.stringify({ id: m.id, type: 'error', payload: [{ message: 'Cannot query field "boom"' }] })); return; }
        let n = 0;
        const max = m.payload.variables?.max ?? 3;
        timer = setInterval(() => {
          n++;
          ws.send(JSON.stringify({ id: m.id, type: 'next', payload: { data: { tick: n, secret: 'tok-SECRET-123456' } } }));
          if (n >= max) { clearInterval(timer); if (max < 100) ws.send(JSON.stringify({ id: m.id, type: 'complete' })); }
        }, 10);
      }
      if (m.type === 'complete') clearInterval(timer);
    });
    ws.on('close', () => clearInterval(timer));
  });
  await new Promise((r) => wss.on('listening', r));
  url = `ws://127.0.0.1:${(wss.address() as { port: number }).port}/graphql`;
});
afterAll(() => wss.close());

function session() {
  const events: TimelineEvent[] = [];
  const states: StreamState[] = [];
  const red = new Redactor();
  red.add('tok-SECRET-123456');
  const s = new GqlWsSession(red, { onEvent: (e) => events.push(e), onState: (st) => states.push(st) });
  const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 10)); };
  return { s, events, states, until };
}
const prep = () => ({ url, headers: [] as [string, string][], subprotocols: [], missingVars: [], verifyTls: true, timeoutMs: 3000 });

describe('GraphQL subscriptions over WebSocket', () => {
  it('init -> ack -> subscribe; next events shown (masked); server complete closes', async () => {
    const { s, events, states, until } = session();
    s.start(prep(), { query: 'subscription { tick }', variables: { max: 3 } });
    await until(() => states.includes('closed') && states.length > 2);
    const rec = seen[seen.length - 1];
    expect(rec.protocol).toBe('graphql-transport-ws');
    expect(rec.msgs.map((m) => m.type)).toEqual(['connection_init', 'pong', 'subscribe']);
    expect(rec.msgs[2].payload).toEqual({ query: 'subscription { tick }', variables: { max: 3 } });
    const data = events.filter((e) => e.kind === 'received');
    expect(data).toHaveLength(3);
    expect(JSON.parse(data[2].text).data.tick).toBe(3);
    expect(events.map((e) => e.text).join('\n')).not.toContain('tok-SECRET-123456');
    expect(events.some((e) => /completed by the server/.test(e.text))).toBe(true);
  });
  it('stop sends complete (unsubscribe) and closes', async () => {
    const { s, events, states, until } = session();
    s.start(prep(), { query: 'subscription { tick }', variables: { max: 1000 } });
    await until(() => events.filter((e) => e.kind === 'received').length >= 2);
    s.stop();
    await until(() => states[states.length - 1] === 'closed');
    const rec = seen[seen.length - 1];
    expect(rec.msgs.map((m) => m.type)).toContain('complete');
  });
  it('server error payload is shown honestly', async () => {
    const { s, events, until } = session();
    s.start(prep(), { query: 'subscription { boom }' });
    await until(() => events.some((e) => e.kind === 'error'));
    expect(events.find((e) => e.kind === 'error')!.text).toBe('Subscription error: Cannot query field "boom"');
    s.stop();
  });
  it('connection refused is an error event, not a hang', async () => {
    const { s, events, states, until } = session();
    s.start({ ...prep(), url: 'ws://127.0.0.1:1/graphql' }, { query: 'subscription { tick }' });
    await until(() => states[states.length - 1] === 'closed');
    expect(events.some((e) => e.kind === 'error')).toBe(true);
  });
  it('detects a subscription operation', () => {
    expect(hasSubscription('subscription { a }')).toBe(true);
    expect(hasSubscription('query Q { a } subscription S { b }')).toBe(true);
    expect(hasSubscription('# subscription\n{ subscriptionCount }')).toBe(false);
  });
});
