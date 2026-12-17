/**
 * WebSocket + SSE against local servers only (no external network).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as http from 'node:http';
import * as https from 'node:https';
import * as net from 'node:net';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import { AddressInfo } from 'node:net';
import { WebSocketServer } from 'ws';
import { ApiRequest, newStreamRequest, parseRequest, serializeRequest } from '../src/model/schema';
import { prepareStream, PreparedStream, typedMessageMask } from '../src/stream/prepare';
import { describeClose, StreamState, TimelineEvent, WsSession } from '../src/stream/websocket';
import { SseParser, SseSession } from '../src/stream/sse';
import { Redactor, REDACTED } from '../src/security/redact';
import { TokenCache } from '../src/auth/oauth2';
import { sendRequest } from '../src/http/send';
import { collectUntrusted, extractOrigin } from '../src/security/hostTrust';
import { runCollection } from '../src/runner/runner';
import { toSnippet } from '../src/snippets';
import { toCurl } from '../src/curl';
import { flattenRequests, scanFolder } from '../src/model/store';

const SECRET = 'tok-SENTINEL-9f2c41';
const PASS = 'pw-SENTINEL-77ab';

let wsBase = '';
let wssBase = '';
let sseBase = '';
let blackhole = '';
let seenHeaders: http.IncomingHttpHeaders = {};
const servers: { close(): void }[] = [];

function listenOn(srv: http.Server | https.Server | net.Server): Promise<number> {
  return new Promise((r) => srv.listen(0, '127.0.0.1', () => r((srv.address() as AddressInfo).port)));
}

function attachWs(server: http.Server | https.Server): WebSocketServer {
  const wss = new WebSocketServer({
    server,
    handleProtocols: (protocols) => (protocols.has('chat.v2') ? 'chat.v2' : protocols.has('chat.v1') ? 'chat.v1' : false),
    verifyClient: (info, cb) => {
      seenHeaders = info.req.headers;
      if (info.req.url === '/private' && info.req.headers.authorization !== `Bearer ${SECRET}`) return cb(false, 401, 'Unauthorized');
      cb(true);
    },
  });
  wss.on('connection', (ws, req) => {
    ws.on('message', (data, isBinary) => {
      const text = data.toString();
      if (text === 'close-me') return ws.close(4001, 'bye from server');
      if (text === 'whoami') return ws.send(`you sent auth ${req.headers.authorization ?? 'none'}`);
      if (text === 'binary') return ws.send(Buffer.from([0, 1, 2, 255]));
      if (text === 'server-ping') return ws.ping('hello');
      ws.send(isBinary ? data : `echo:${text}`);
    });
  });
  return wss;
}

beforeAll(async () => {
  const srv = http.createServer();
  attachWs(srv);
  wsBase = `ws://127.0.0.1:${await listenOn(srv)}`;
  servers.push(srv);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-wss-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
  const tls = https.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) });
  attachWs(tls);
  wssBase = `wss://127.0.0.1:${await listenOn(tls)}`;
  servers.push(tls);

  const sse = http.createServer((req, res) => {
    seenHeaders = req.headers;
    if (req.url === '/events') {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(': keep-alive comment\n\n');
      res.write('retry: 3000\nid: 1\ndata: hello\n\n');
      res.write(`event: tick\nid: 2\ndata: {"n":2,\ndata: "token":"${SECRET}"}\n\n`);
      setTimeout(() => {
        res.write('data: split-');
        setTimeout(() => res.end('across-chunks\r\n\r\n'), 20);
      }, 20);
      return;
    }
    if (req.url === '/forever') {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write('data: first\n\n');
      const t = setInterval(() => res.write(': ping\n\n'), 50);
      req.on('close', () => clearInterval(t));
      return;
    }
    if (req.url === '/json') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(`{"token":"${SECRET}"}`);
      return;
    }
    if (req.url === '/hang') return; // never answers
    res.writeHead(404);
    res.end('nope');
  });
  sseBase = `http://127.0.0.1:${await listenOn(sse)}`;
  servers.push(sse);

  // Accepts TCP, never speaks: tests the WebSocket connect timeout.
  const hole = net.createServer((s) => s.on('error', () => undefined));
  blackhole = `ws://127.0.0.1:${await listenOn(hole)}`;
  servers.push(hole);
});

afterAll(() => {
  for (const s of servers) s.close();
});

function wsReq(url: string, extra: Partial<ApiRequest> = {}): ApiRequest {
  return { ...newStreamRequest('ws', 'websocket', url), ...extra };
}

async function prep(req: ApiRequest, maps: Record<string, string>[] = [], redactor = new Redactor()): Promise<PreparedStream> {
  const r = await prepareStream(req, maps, { timeoutMs: 2000, redactor, cache: new TokenCache(), send: sendRequest });
  if (!r.ok) throw new Error(r.error);
  return r.value;
}

function collector() {
  const events: TimelineEvent[] = [];
  const states: StreamState[] = [];
  const waiters: (() => void)[] = [];
  const h = {
    onEvent: (e: TimelineEvent) => { events.push(e); waiters.splice(0).forEach((w) => w()); },
    onState: (s: StreamState) => { states.push(s); waiters.splice(0).forEach((w) => w()); },
  };
  const until = (pred: () => boolean, ms = 3000) => new Promise<void>((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`timeout; events: ${JSON.stringify(events)} states: ${states}`)), ms);
    const check = () => { if (pred()) { clearTimeout(t); resolve(); } else waiters.push(check); };
    check();
  });
  return { events, states, h, until };
}

describe('schema: protocol field', () => {
  it('round-trips a websocket request with subprotocols and a JSON message draft', () => {
    const r = wsReq('{{wsBase}}/chat', { websocket: { subprotocols: ['chat.v2', 'chat.v1'] }, body: { type: 'json', content: '{"hi":1}' }, settings: { verifySsl: false, timeoutMs: 5000 } });
    const text = serializeRequest(r);
    const o = JSON.parse(text);
    expect(Object.keys(o).slice(0, 4)).toEqual(['kind', 'version', 'protocol', 'name']);
    expect(o.protocol).toBe('websocket');
    expect(o.method).toBe('GET');
    expect(o.websocket).toEqual({ subprotocols: ['chat.v2', 'chat.v1'] });
    expect(serializeRequest(parseRequest(text))).toBe(text);
  });
  it('http requests do not gain a protocol key (existing files unchanged)', () => {
    const text = '{\n  "kind": "request",\n  "version": 1,\n  "name": "a",\n  "method": "GET",\n  "url": "x",\n  "params": [],\n  "headers": [],\n  "body": {\n    "type": "none"\n  },\n  "auth": {\n    "type": "none"\n  }\n}\n';
    expect(serializeRequest(parseRequest(text))).toBe(text);
    expect(parseRequest(text).protocol).toBeUndefined();
  });
  it('round-trips sse', () => {
    const text = serializeRequest(newStreamRequest('s', 'sse', 'http://x/events'));
    expect(JSON.parse(text).protocol).toBe('sse');
    expect(parseRequest(text).protocol).toBe('sse');
  });
  it('rejects invalid combinations', () => {
    const base = { kind: 'request', version: 1, name: 'n', url: 'ws://x' };
    const bad = (o: object) => () => parseRequest(JSON.stringify({ ...base, ...o }));
    expect(bad({ protocol: 'mqtt' })).toThrow(/unknown protocol/);
    expect(bad({ protocol: 'sse', method: 'POST' })).toThrow(/GET/);
    expect(bad({ protocol: 'sse', body: { type: 'json', content: '{}' } })).toThrow(/body/);
    expect(bad({ protocol: 'websocket', body: { type: 'form-data', form: [] } })).toThrow(/none, text or json/);
    expect(bad({ protocol: 'websocket', websocket: { subprotocols: ['bad proto'] } })).toThrow(/subprotocols/);
    expect(bad({ protocol: 'websocket', websocket: { subprotocols: ['a', 'a'] } })).toThrow(/duplicates/);
    expect(bad({ websocket: { subprotocols: ['a'] } })).toThrow(/only allowed/);
  });
});

describe('host gate covers ws/wss', () => {
  it('ws origins are their own origins', () => {
    expect(extractOrigin('wss://api.example.com/socket')).toMatchObject({ ok: true, origin: 'wss://api.example.com' });
    const r = wsReq('wss://{{host}}/s', { headers: [{ name: 'Authorization', value: 'Bearer {{apiToken}}' }] });
    const u = collectUntrusted([{ name: 'ws', request: r }], [{ host: 'api.example.com', apiToken: SECRET }], ['https://api.example.com']);
    expect(u).toEqual([{ origin: 'wss://api.example.com', requestNames: ['ws'], varNames: ['apiToken', 'host'] }]);
    expect(JSON.stringify(u)).not.toContain(SECRET);
    expect(collectUntrusted([{ name: 'ws', request: r }], [{ host: 'api.example.com' }], ['wss://api.example.com'])).toEqual([]);
    expect(collectUntrusted([{ name: 'l', request: wsReq('ws://localhost:9/x') }], [], [])).toEqual([]);
  });
});

describe('prepareStream', () => {
  it('substitutes vars, applies auth, registers secrets', async () => {
    const red = new Redactor();
    const r = wsReq('{{base}}/p', { auth: { type: 'basic', username: 'u', password: '{{password}}' }, headers: [{ name: 'X-Api-Key', value: '{{k}}' }], websocket: { subprotocols: ['chat.v1'] } });
    const p = await prep(r, [{ base: 'ws://h', password: PASS, k: 'key-SENTINEL-1' }], red);
    expect(p.url).toBe('ws://h/p');
    expect(p.subprotocols).toEqual(['chat.v1']);
    expect(p.headers.find(([k]) => k === 'Authorization')?.[1]).toMatch(/^Basic /);
    expect(red.redact(`x ${PASS} key-SENTINEL-1 ${p.headers.find(([k]) => k === 'Authorization')?.[1]}`)).not.toMatch(/SENTINEL|Basic [A-Za-z0-9]/);
  });
  it('scheme-less websocket URL means ws://; http:// is refused', async () => {
    expect((await prep(wsReq('localhost:1/x'))).url).toBe('ws://localhost:1/x');
    const bad = await prepareStream(wsReq('https://h/x'), [], { timeoutMs: 100, redactor: new Redactor(), cache: new TokenCache(), send: sendRequest });
    expect(bad).toMatchObject({ ok: false });
    expect(!bad.ok && bad.error).toMatch(/ws:\/\/ or wss:\/\//);
  });
  it('blocks unresolved variables unless allowed', async () => {
    const r = await prepareStream(wsReq('ws://h/{{nope}}'), [], { timeoutMs: 100, redactor: new Redactor(), cache: new TokenCache(), send: sendRequest });
    expect(r).toMatchObject({ ok: false, missingVars: ['nope'] });
  });
  it('sse adds Accept: text/event-stream', async () => {
    const p = await prep(newStreamRequest('s', 'sse', 'http://h/e'));
    expect(p.headers).toContainEqual(['Accept', 'text/event-stream']);
  });
});

describe('WebSocket session (local server)', () => {
  it('connects, echoes text, shows sizes and timestamps, closes 1000', async () => {
    const c = collector();
    const s = new WsSession(new Redactor(), c.h);
    s.connect(await prep(wsReq(`${wsBase}/echo`)));
    await c.until(() => c.states.includes('open'));
    expect(s.send('héllo')).toBeUndefined();
    await c.until(() => c.events.some((e) => e.kind === 'received'));
    const sent = c.events.find((e) => e.kind === 'sent')!;
    const got = c.events.find((e) => e.kind === 'received')!;
    expect(sent).toMatchObject({ dir: 'out', text: 'héllo', size: 6 });
    expect(got).toMatchObject({ dir: 'in', text: 'echo:héllo', size: 11 });
    expect(typeof got.at).toBe('number');
    expect(c.events.some((e) => e.kind === 'info' && /Handshake 101/.test(e.text))).toBe(true);
    s.close();
    await c.until(() => c.states.at(-1) === 'closed');
    expect(c.events.find((e) => e.kind === 'close')).toMatchObject({ code: 1000, text: 'Closed 1000 (Normal closure)' });
    expect(c.states).toEqual(['connecting', 'open', 'closing', 'closed']);
  });

  it('negotiates a subprotocol', async () => {
    const c = collector();
    const s = new WsSession(new Redactor(), c.h);
    s.connect(await prep(wsReq(`${wsBase}/x`, { websocket: { subprotocols: ['chat.v1', 'chat.v2'] } })));
    await c.until(() => c.states.includes('open'));
    expect(seenHeaders['sec-websocket-protocol']).toBe('chat.v1,chat.v2');
    expect(c.events.find((e) => e.kind === 'open')!.text).toMatch(/subprotocol chat\.v2/);
    s.dispose();
  });

  it('sends the auth header from {{vars}} and masks the token everywhere it is echoed', async () => {
    const c = collector();
    const red = new Redactor();
    const s = new WsSession(red, c.h);
    s.connect(await prep(wsReq(`${wsBase}/private`, { auth: { type: 'bearer', token: '{{apiToken}}' } }), [{ apiToken: SECRET }], red));
    await c.until(() => c.states.includes('open'));
    expect(seenHeaders.authorization).toBe(`Bearer ${SECRET}`);
    s.send('whoami');
    s.send(`I typed ${SECRET} myself`);
    await c.until(() => c.events.filter((e) => e.kind === 'received').length === 2);
    const all = JSON.stringify(c.events);
    expect(all).not.toContain(SECRET);
    expect(c.events.filter((e) => e.kind === 'received')[0].text).toBe(`you sent auth ${REDACTED}`);
    expect(c.events.filter((e) => e.kind === 'sent')[1].text).toBe(`I typed ${REDACTED} myself`);
    // Handshake INFO shows the sent request headers too, with the credential masked.
    const hs = c.events.find((e) => e.kind === 'info' && /Handshake request/.test(e.text))!.text;
    expect(hs).toMatch(/^Handshake request\nGET \/private HTTP\/1\.1\n/);
    expect(hs).toContain('authorization: Bearer \u2022\u2022\u2022\u2022\u2022\u2022');
    expect(hs).toContain('sec-websocket-version: 13');
    expect(hs).toMatch(/sec-websocket-key: [A-Za-z0-9+/=]{24}/);
    expect(hs).toMatch(/upgrade: websocket/i);
    expect(hs).toMatch(/Handshake 101/);
    s.dispose();
  });

  it('own panel (unmaskIncoming): incoming frames as received; typed text plain; secret variables and handshake request still masked', async () => {
    const c = collector();
    const red = new Redactor();
    const maps = [{ apiToken: SECRET }];
    const s = new WsSession(red, c.h, { unmaskIncoming: true });
    s.connect(await prep(wsReq(`${wsBase}/private`, { auth: { type: 'bearer', token: '{{apiToken}}' } }), maps, red));
    await c.until(() => c.states.includes('open'));
    s.send('whoami', typedMessageMask(['whoami'], maps));
    s.send(`I typed ${SECRET} myself`, typedMessageMask([`I typed ${SECRET} myself`], maps));
    s.send(`var ${SECRET}`, typedMessageMask(['var {{apiToken}}'], maps));
    await c.until(() => c.events.filter((e) => e.kind === 'received').length === 3);
    const recv = c.events.filter((e) => e.kind === 'received').map((e) => e.text);
    expect(recv[0]).toBe(`you sent auth Bearer ${SECRET}`);
    expect(recv[1]).toBe(`echo:I typed ${SECRET} myself`);
    const sent = c.events.filter((e) => e.kind === 'sent').map((e) => e.text);
    expect(sent).toEqual(['whoami', `I typed ${SECRET} myself`, `var ${REDACTED}`]);
    const hs = c.events.find((e) => e.kind === 'info' && /Handshake request/.test(e.text))!.text;
    expect(hs.split('Handshake 101')[0]).not.toContain(SECRET);
    // Errors stay masked.
    s.send('close-me');
    await c.until(() => c.states.at(-1) === 'closed');
    expect(c.events.find((e) => e.kind === 'close')!.text).toContain('bye from server');
    s.dispose();
  });

  it('SSE own panel shows event data as received; default (MCP) masks it', async () => {
    for (const unmaskIncoming of [true, false]) {
      const c = collector();
      const red = new Redactor();
      red.add(SECRET);
      const s = new SseSession(red, c.h, { unmaskIncoming });
      void s.connect(await prep({ ...newStreamRequest('e', 'sse', `${sseBase}/events`) }, [], red));
      await c.until(() => c.events.some((e) => e.kind === 'event' && e.event === 'tick'));
      const tick = c.events.find((e) => e.event === 'tick')!.text;
      expect(tick).toBe(`{"n":2,\n"token":"${unmaskIncoming ? SECRET : REDACTED}"}`);
      s.close();
    }
  });

  it('shows a refused upgrade (401) with status, never connects', async () => {
    const c = collector();
    const s = new WsSession(new Redactor(), c.h);
    s.connect(await prep(wsReq(`${wsBase}/private`)));
    await c.until(() => c.states.at(-1) === 'closed' && c.states.length > 1);
    expect(c.states).not.toContain('open');
    expect(c.events.find((e) => e.kind === 'error')!.text).toMatch(/refused the WebSocket upgrade: HTTP 401/);
  });

  it('shows server close code and reason; binary; server ping answered with pong', async () => {
    const c = collector();
    const s = new WsSession(new Redactor(), c.h);
    s.connect(await prep(wsReq(`${wsBase}/x`)));
    await c.until(() => c.states.includes('open'));
    s.send('binary');
    s.send('server-ping');
    await c.until(() => c.events.some((e) => e.kind === 'ping' && e.dir === 'in') && c.events.some((e) => e.binary));
    expect(c.events.find((e) => e.binary)).toMatchObject({ size: 4, text: '[binary 4 bytes]' });
    expect(c.events.find((e) => e.binary)?.hex).toContain('00 01 02 ff');
    expect(c.events.find((e) => e.kind === 'ping' && e.dir === 'in')!.text).toBe('hello');
    expect(s.ping()).toBeUndefined();
    await c.until(() => c.events.some((e) => e.kind === 'pong' && e.dir === 'in'));
    s.send('close-me');
    await c.until(() => c.states.at(-1) === 'closed');
    expect(c.events.find((e) => e.kind === 'close')).toMatchObject({ code: 4001, text: 'Closed 4001 (Application-defined): bye from server' });
    expect(s.send('late')).toBe('Not connected.');
  });

  it('times out a connect that never completes (no hang)', async () => {
    const c = collector();
    const s = new WsSession(new Redactor(), c.h);
    const p = await prep(wsReq(blackhole, { settings: { timeoutMs: 300 } }));
    expect(p.timeoutMs).toBe(300);
    const t0 = Date.now();
    s.connect(p);
    await c.until(() => c.states.at(-1) === 'closed' && c.states.length > 1, 3000);
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(c.events.find((e) => e.kind === 'error')!.text).toMatch(/timed out/i);
  });

  it('wss: self-signed refused by default, accepted with verifySsl false', async () => {
    const c = collector();
    const s = new WsSession(new Redactor(), c.h);
    s.connect(await prep(wsReq(`${wssBase}/x`)));
    await c.until(() => c.states.at(-1) === 'closed' && c.states.length > 1);
    expect(c.events.find((e) => e.kind === 'error')!.text).toMatch(/TLS\/certificate check failed/);
    const c2 = collector();
    const s2 = new WsSession(new Redactor(), c2.h);
    const p = await prep(wsReq(`${wssBase}/x`, { settings: { verifySsl: false } }));
    expect(p.verifyTls).toBe(false);
    s2.connect(p);
    await c2.until(() => c2.states.includes('open'));
    s2.dispose();
  });

  it('disconnect while connecting cancels', async () => {
    const c = collector();
    const s = new WsSession(new Redactor(), c.h);
    s.connect(await prep(wsReq(blackhole)));
    s.close();
    expect(c.states).toEqual(['connecting', 'closed']);
  });

  it('describeClose names standard codes', () => {
    expect(describeClose(1006, '')).toBe('Closed 1006 (Abnormal closure (no close frame))');
    expect(describeClose(1011, 'boom')).toBe('Closed 1011 (Internal server error): boom');
  });
});

describe('SSE parser', () => {
  it('follows the event-stream rules', () => {
    const p = new SseParser();
    const out = p.feed('﻿data: a\ndata:b\nevent: e1\nid: 7\nretry: 10\n\n:comment\n\nretry: x\ndata\n\n');
    expect(out).toEqual([
      { event: 'e1', data: 'a\nb', id: '7', retry: 10 },
      // Spec: the last event ID persists until changed.
      { event: 'message', data: '', id: '7' },
    ]);
    expect(p.feed('data: part')).toEqual([]);
    expect(p.feed('ial\r')).toEqual([]);
    expect(p.feed('\n\r\n')).toEqual([{ event: 'message', data: 'partial', id: '7' }]);
  });
});

describe('SSE session (local server)', () => {
  it('receives events with event/id/data/retry, masks secrets, ends cleanly', async () => {
    const c = collector();
    const red = new Redactor();
    const s = new SseSession(red, c.h);
    const r = { ...newStreamRequest('s', 'sse', `${sseBase}/events`), headers: [{ name: 'Authorization', value: 'Bearer {{apiToken}}' }] };
    await s.connect(await prep(r, [{ apiToken: SECRET }], red));
    expect(seenHeaders.accept).toBe('text/event-stream');
    expect(seenHeaders.authorization).toBe(`Bearer ${SECRET}`);
    const ev = c.events.filter((e) => e.kind === 'event');
    expect(ev.map((e) => [e.event, e.id, e.retry, e.text])).toEqual([
      ['message', '1', 3000, 'hello'],
      ['tick', '2', undefined, `{"n":2,\n"token":"${REDACTED}"}`],
      ['message', '2', undefined, 'split-across-chunks'],
    ]);
    expect(JSON.stringify(c.events)).not.toContain(SECRET);
    expect(c.states).toEqual(['connecting', 'open', 'closed']);
    expect(c.events.at(-1)!.text).toMatch(/Stream ended by the server/);
  });

  it('disconnect stops a never-ending stream', async () => {
    const c = collector();
    const s = new SseSession(new Redactor(), c.h);
    const done = s.connect(await prep(newStreamRequest('s', 'sse', `${sseBase}/forever`)));
    await c.until(() => c.events.some((e) => e.kind === 'event'));
    s.close();
    await done;
    expect(c.states.at(-1)).toBe('closed');
    expect(c.events.at(-1)).toMatchObject({ kind: 'close', text: 'Disconnected.' });
  });

  it('reports a non-event-stream response (masked) and 404', async () => {
    const red = new Redactor();
    red.add(SECRET);
    const c = collector();
    await new SseSession(red, c.h).connect(await prep(newStreamRequest('s', 'sse', `${sseBase}/json`)));
    const err = c.events.find((e) => e.kind === 'error')!.text;
    expect(err).toMatch(/not text\/event-stream/);
    expect(err).not.toContain(SECRET);
    const c2 = collector();
    await new SseSession(red, c2.h).connect(await prep(newStreamRequest('s', 'sse', `${sseBase}/missing`)));
    expect(c2.events.find((e) => e.kind === 'error')!.text).toMatch(/HTTP 404/);
  });

  it('connect timeout when no headers arrive', async () => {
    const c = collector();
    const t0 = Date.now();
    await new SseSession(new Redactor(), c.h).connect(await prep({ ...newStreamRequest('s', 'sse', `${sseBase}/hang`), settings: { timeoutMs: 300 } }));
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(c.events.find((e) => e.kind === 'error')!.text).toMatch(/timed out after 300 ms/);
  });
});

describe('collection runner skips streaming requests', () => {
  it('reports SKIPPED, does not send, does not count as failure', async () => {
    let sent = 0;
    const send = async () => { sent++; return { ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: 0, headers: [], contentType: '', body: '', binary: false, truncated: false }; };
    const items = [
      { file: 'a', label: 'ws', request: wsReq('ws://x') },
      { file: 'b', label: 'sse', request: newStreamRequest('s', 'sse', 'http://x') },
      { file: 'c', label: 'http', request: { ...newStreamRequest('h', 'sse', 'http://x'), protocol: undefined } },
    ];
    const s = await runCollection(items, [], send);
    expect(sent).toBe(1);
    expect(s).toMatchObject({ passed: 1, failed: 0, skipped: 2 });
    expect(s.results[0]).toMatchObject({ skipped: true, method: 'WS' });
    expect(s.results[0].message).toMatch(/^SKIPPED: WebSocket/);
  });
});

describe('exports, tree badge', () => {
  it('WebSocket has no cURL/snippet export; SSE cURL uses -N', () => {
    expect(() => toSnippet(wsReq('ws://x'), 'fetch')).toThrow(/not available for WebSocket/);
    expect(() => toCurl(wsReq('ws://x'))).toThrow(/not available for WebSocket/);
    expect(toSnippet(newStreamRequest('s', 'sse', 'https://h/e'), 'curl')).toMatch(/^curl -N /);
  });
  it('tree shows WS / SSE badges', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-tree-'));
    const f1 = path.join(dir, 'a.json');
    const f2 = path.join(dir, 'b.json');
    fs.writeFileSync(f1, serializeRequest(wsReq('ws://x')));
    fs.writeFileSync(f2, serializeRequest(newStreamRequest('s', 'sse', 'http://x')));
    void f1; void f2;
    expect(flattenRequests(scanFolder(dir)).map((n) => n.method).sort()).toEqual(['SSE', 'WS']);
  });
});
