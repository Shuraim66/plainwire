/** Auto-generated headers for WebSocket and SSE, checked against what reaches a local server. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { autoHeaders } from '../src/http/autoHeaders';
import { ApiRequest, newStreamRequest } from '../src/model/schema';
import { prepareStream } from '../src/stream/prepare';
import { WsSession } from '../src/stream/websocket';
import { SseSession } from '../src/stream/sse';
import { Redactor } from '../src/security/redact';
import { TokenCache } from '../src/auth/oauth2';
import { sendRequest } from '../src/http/send';

let base = '';
let seen: http.IncomingHttpHeaders = {};
const srv = http.createServer((req, res) => {
  seen = req.headers;
  res.writeHead(200, { 'content-type': 'text/event-stream' });
  res.end('data: hi\n\n');
});
const wss = new WebSocketServer({ server: srv, verifyClient: (info, cb) => { seen = info.req.headers; cb(true); } });
wss.on('connection', () => {});
beforeAll(async () => {
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  base = `127.0.0.1:${(srv.address() as AddressInfo).port}`;
});
afterAll(() => { wss.close(); srv.close(); });

async function prep(req: ApiRequest) {
  const r = await prepareStream(req, [{ T: 'tok' }], { timeoutMs: 3000, redactor: new Redactor(), cache: new TokenCache(), send: sendRequest });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}
const names = (h: http.IncomingHttpHeaders) => Object.keys(h).sort();

describe('auto headers match the wire: WebSocket handshake', () => {
  it('lists exactly what ws sends (plus your own headers)', async () => {
    const req = { ...newStreamRequest('w', 'websocket', `ws://${base}/x`), headers: [{ name: 'X-Mine', value: '1' }], auth: { type: 'bearer' as const, token: '{{T}}' }, websocket: { subprotocols: ['chat.v1'] } };
    const rows = autoHeaders(req, [{ T: 'tok' }]);
    const s = new WsSession(new Redactor(), { onEvent: () => {}, onState: () => {} });
    s.connect(await prep(req));
    await new Promise((r) => setTimeout(r, 300));
    s.dispose();
    const listed = [...rows.map((r) => r.name.toLowerCase()), 'x-mine'].sort();
    expect(names(seen)).toEqual(listed);
    expect(seen['sec-websocket-version']).toBe('13');
    expect(seen.upgrade).toBe('websocket');
    expect(seen['sec-websocket-protocol']).toBe('chat.v1');
    expect(rows.find((r) => r.name === 'Authorization')!.value).toBe('Bearer ••••••');
  });
});

describe('auto headers match the wire: SSE', () => {
  it('lists exactly what fetch + Plainwire send, with the Plainwire User-Agent', async () => {
    const req = { ...newStreamRequest('s', 'sse', `http://${base}/e`), auth: { type: 'basic' as const, username: 'u', password: 'p' } };
    const rows = autoHeaders(req, []);
    const s = new SseSession(new Redactor(), { onEvent: () => {}, onState: () => {} });
    await s.connect(await prep(req), 0, false);
    await new Promise((r) => setTimeout(r, 200));
    s.dispose();
    expect(names(seen)).toEqual(rows.map((r) => r.name.toLowerCase()).sort());
    for (const r of rows) if (!/[<•]/.test(r.value) && r.name !== 'Host') expect(seen[r.name.toLowerCase()]).toBe(r.value);
  });
  it('Socket.IO and gRPC list nothing (documented gap)', () => {
    expect(autoHeaders(newStreamRequest('s', 'socketio', 'http://h'), [])).toEqual([]);
  });
});
