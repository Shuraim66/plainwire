import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as https from 'node:https';
import * as os from 'node:os';
import * as path from 'node:path';
import { AddressInfo } from 'node:net';
import { Server } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkEventName, emitPayload, parseSioUrl, showArgs, SioSession } from '../src/stream/socketio';
import { Redactor } from '../src/security/redact';
import { StreamState, TimelineEvent } from '../src/stream/websocket';
import { isStreaming, newRequest, parseRequest, serializeRequest } from '../src/model/schema';
import { prepareStream } from '../src/stream/prepare';
import { TokenCache } from '../src/auth/oauth2';
import { sendRequest } from '../src/http/send';
import { extractOrigin } from '../src/security/hostTrust';
import { toCurl } from '../src/curl';
import { runCollection } from '../src/runner/runner';

const SECRET = 'sio-secret-token-123456';
let httpSrv: http.Server;
let io: Server;
let port = 0;
const seenAuth: (string | undefined)[] = [];
const seenTransport: string[] = [];

beforeAll(async () => {
  httpSrv = http.createServer();
  io = new Server(httpSrv, { path: '/rt/socket.io' });
  io.use((socket, next) => {
    seenAuth.push(socket.handshake.headers.authorization);
    seenTransport.push(socket.conn.transport.name);
    if (socket.handshake.headers.authorization !== `Bearer ${SECRET}`) return next(new Error('unauthorized'));
    next();
  });
  const onConn = (socket: import('socket.io').Socket) => {
    socket.emit('welcome', { ns: socket.nsp.name, q: socket.handshake.query.room ?? null, token: SECRET });
    socket.onAny((ev: string, ...args: unknown[]) => socket.emit('echo', ev, ...args));
    socket.on('bye', () => socket.disconnect(true));
  };
  io.on('connection', onConn);
  io.of('/chat').use((socket, next) => (socket.handshake.headers.authorization === `Bearer ${SECRET}` ? next() : next(new Error('unauthorized')))).on('connection', onConn);
  await new Promise<void>((r) => httpSrv.listen(0, '127.0.0.1', () => r()));
  port = (httpSrv.address() as AddressInfo).port;
});

afterAll(async () => {
  io.close();
  await new Promise((r) => httpSrv.close(() => r(undefined)));
});

function session() {
  const red = new Redactor();
  red.add(SECRET);
  const events: TimelineEvent[] = [];
  const states: StreamState[] = [];
  const s = new SioSession(red, { onEvent: (e) => events.push(e), onState: (st) => states.push(st) });
  return { s, events, states };
}
const until = async (f: () => boolean, ms = 3000) => {
  const t = Date.now();
  while (!f()) {
    if (Date.now() - t > ms) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};
const prepared = (url: string, auth = true) => ({ url, headers: auth ? ([['Authorization', `Bearer ${SECRET}`]] as [string, string][]) : [], subprotocols: [], missingVars: [], verifyTls: true, timeoutMs: 2000 });

describe('socket.io helpers', () => {
  it('parses urls into origin, namespace, query and path', () => {
    expect(parseSioUrl('ws://h:3000/chat?room=1')).toEqual({ ok: true, value: { origin: 'http://h:3000', namespace: '/chat', query: { room: '1' }, path: '/socket.io' } });
    expect(parseSioUrl('https://h/', { path: '/rt' })).toEqual({ ok: true, value: { origin: 'https://h', namespace: '/', query: {}, path: '/rt' } });
    expect(parseSioUrl('wss://h/a/b/')).toMatchObject({ ok: true, value: { origin: 'https://h', namespace: '/a/b' } });
    expect(parseSioUrl('ftp://h')).toMatchObject({ ok: false });
    expect(parseSioUrl('http://u:p@h')).toMatchObject({ ok: false });
  });
  it('checks event names and payloads', () => {
    expect(checkEventName('chat')).toBeUndefined();
    expect(checkEventName('connect')).toMatch(/reserved/);
    expect(checkEventName('')).toMatch(/1-200/);
    expect(checkEventName('a\nb')).toMatch(/one line/);
    expect(emitPayload('{"a":1}', true)).toEqual({ ok: true, value: { a: 1 } });
    expect(emitPayload('  ', true)).toEqual({ ok: true, value: undefined });
    expect(emitPayload('{', true)).toMatchObject({ ok: false });
    expect(emitPayload('{', false)).toEqual({ ok: true, value: '{' });
  });
  it('renders args with masking and binary', () => {
    const red = new Redactor();
    red.add(SECRET);
    const r = showArgs(['x', { t: SECRET }, Buffer.from([1, 2])], red.redact);
    expect(r.text).not.toContain(SECRET);
    expect(r.text).toContain('[binary 2 bytes]');
    expect(r.binary).toBe(true);
  });
});

describe('socket.io schema', () => {
  it('round-trips and is streaming', () => {
    const req = { ...newRequest('s', 'GET', 'http://h/chat'), protocol: 'socketio' as const, socketio: { path: '/rt', event: 'chat' }, body: { type: 'json' as const, content: '{}' } };
    const back = parseRequest(serializeRequest(req));
    expect(back.protocol).toBe('socketio');
    expect(back.socketio).toEqual({ path: '/rt', event: 'chat' });
    expect(isStreaming(back)).toBe(true);
    const plain = parseRequest(serializeRequest({ ...req, socketio: undefined }));
    expect(plain.socketio).toBeUndefined();
    expect(JSON.parse(serializeRequest({ ...req, socketio: undefined })).socketio).toBeUndefined();
    expect(() => toCurl(back)).toThrow(/Socket.IO/);
  });
  it('host gate uses the literal origin', () => {
    expect(extractOrigin('http://h:3000/chat')).toMatchObject({ ok: true, origin: 'http://h:3000' });
    expect(extractOrigin('ws://h:3000/chat')).toMatchObject({ ok: true, origin: 'ws://h:3000' });
  });
  it('prepareStream accepts http(s) and ws(s) and rejects others', async () => {
    const base = { ...newRequest('s', 'GET', ''), protocol: 'socketio' as const };
    const opts = { timeoutMs: 100, redactor: new Redactor(), cache: new TokenCache(), send: sendRequest };
    for (const u of ['http://h/x', 'https://h', 'ws://h', 'wss://h']) expect((await prepareStream({ ...base, url: u }, [], opts)).ok).toBe(true);
    const bad = await prepareStream({ ...base, url: 'grpc://h:1' }, [], opts);
    expect(bad).toMatchObject({ ok: false });
    expect(!bad.ok && bad.error).toMatch(/Socket.IO/);
  });
  it('collection runner skips without contacting the server', async () => {
    const before = seenAuth.length;
    const req = { ...newRequest('s', 'GET', `http://127.0.0.1:${port}/`), protocol: 'socketio' as const };
    const out = await runCollection([{ label: 's', file: 's.json', request: req }], [], sendRequest, { timeoutMs: 1000 });
    expect(out.results[0]).toMatchObject({ skipped: true, method: 'SIO' });
    expect(out.results[0].message).toMatch(/SKIPPED: Socket.IO/);
    expect(seenAuth.length).toBe(before);
  });
});

describe('SioSession against a local socket.io server', () => {
  it('connects over websocket only with headers, receives, emits and masks', async () => {
    const { s, events, states } = session();
    s.connect(prepared(`ws://127.0.0.1:${port}/?room=r1`), { path: '/rt/socket.io' });
    await until(() => s.current === 'open');
    await until(() => events.some((e) => e.event === 'welcome'));
    expect(seenTransport.at(-1)).toBe('websocket');
    const w = events.find((e) => e.event === 'welcome')!;
    expect(w.text).toContain('"q":"r1"');
    expect(w.text).not.toContain(SECRET);
    expect(s.emit('chat', { msg: 'hi', key: SECRET })).toBeUndefined();
    expect(s.emit('plain', 'text')).toBeUndefined();
    expect(s.emit('noargs', undefined)).toBeUndefined();
    await until(() => events.filter((e) => e.event === 'echo').length === 3);
    const echoes = events.filter((e) => e.event === 'echo').map((e) => e.text);
    expect(echoes[0]).toContain('"chat", {"msg":"hi"');
    expect(echoes.join()).not.toContain(SECRET);
    expect(echoes[1]).toBe('"plain", "text"');
    expect(echoes[2]).toBe('"noargs"');
    const sent = events.filter((e) => e.kind === 'sent');
    expect(sent.map((e) => e.event)).toEqual(['chat', 'plain', 'noargs']);
    expect(JSON.stringify(events)).not.toContain(SECRET);
    expect(s.emit('connect', 1)).toMatch(/reserved/);
    s.close();
    expect(s.current).toBe('closed');
    expect(states).toContain('connecting');
    expect(s.emit('x', 1)).toBe('Not connected.');
  });

  it('connects to a namespace from the URL path', async () => {
    const { s, events } = session();
    s.connect(prepared(`http://127.0.0.1:${port}/chat`), { path: '/rt/socket.io' });
    await until(() => events.some((e) => e.event === 'welcome'));
    expect(events.find((e) => e.event === 'welcome')!.text).toContain('"ns":"/chat"');
    s.dispose();
  });

  it('reports a server-side disconnect', async () => {
    const { s, events } = session();
    s.connect(prepared(`http://127.0.0.1:${port}`), { path: '/rt/socket.io' });
    await until(() => s.current === 'open');
    s.emit('bye', undefined);
    await until(() => s.current === 'closed');
    expect(events.at(-1)).toMatchObject({ kind: 'close' });
    expect(events.at(-1)!.text).toMatch(/io server disconnect/);
  });

  it('reports middleware rejection as a connect error and does not reconnect', async () => {
    const { s, events } = session();
    const n = seenAuth.length;
    s.connect(prepared(`http://127.0.0.1:${port}`, false), { path: '/rt/socket.io' });
    await until(() => s.current === 'closed' && events.some((e) => e.kind === 'error'));
    expect(events.find((e) => e.kind === 'error')!.text).toMatch(/connect failed: unauthorized/);
    await new Promise((r) => setTimeout(r, 300));
    expect(seenAuth.length).toBe(n + 1);
  });

  it('reports a wrong path / closed port', async () => {
    const { s, events } = session();
    s.connect(prepared(`http://127.0.0.1:${port}`), { path: '/nope' });
    await until(() => s.current === 'closed' && events.some((e) => e.kind === 'error'));
    const { s: s2, events: e2 } = session();
    s2.connect(prepared('http://127.0.0.1:1'));
    await until(() => s2.current === 'closed' && e2.some((e) => e.kind === 'error'));
    expect(e2[0].text).toMatch(/connect failed/);
  });

  it('verifies TLS by default and connects with verification off only when asked', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-sio-'));
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=127.0.0.1'], { stdio: 'ignore' });
    const tls = https.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) });
    const tio = new Server(tls);
    tio.on('connection', (sk) => sk.emit('hello', 1));
    await new Promise<void>((r) => tls.listen(0, '127.0.0.1', () => r()));
    const url = `https://127.0.0.1:${(tls.address() as AddressInfo).port}`;
    try {
      const a = session();
      a.s.connect(prepared(url));
      await until(() => a.s.current === 'closed' && a.events.some((e) => e.kind === 'error'));
      expect(a.events.some((e) => e.kind === 'open')).toBe(false);
      const b = session();
      b.s.connect({ ...prepared(url), verifyTls: false });
      await until(() => b.events.some((e) => e.event === 'hello'));
      b.s.dispose();
    } finally {
      tio.close();
      await new Promise((r) => tls.close(() => r(undefined)));
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('rejects a bad scheme without connecting', () => {
    const { s, events } = session();
    s.connect(prepared('grpc://127.0.0.1:1'));
    expect(s.current).toBe('closed');
    expect(events[0].text).toMatch(/Unsupported URL scheme/);
  });
});

describe('socket.io own panel (unmaskIncoming)', () => {
  it('received events as received; default masks them', async () => {
    for (const unmaskIncoming of [true, false]) {
      const red = new Redactor();
      red.add(SECRET);
      const events: TimelineEvent[] = [];
      const states: StreamState[] = [];
      const s = new SioSession(red, { onEvent: (e) => events.push(e), onState: (st) => states.push(st) }, { unmaskIncoming });
      s.connect(prepared(`http://127.0.0.1:${port}/?room=r1`), { path: '/rt/socket.io' });
      await until(() => events.some((e) => e.kind === 'received' && e.event === 'welcome'));
      const w = events.find((e) => e.event === 'welcome')!.text;
      expect(w).toContain(unmaskIncoming ? SECRET : '<masked>');
      // Typed literal text stays plain with the editor's mask (no secret variables used).
      s.emit('say', `typed ${SECRET}`, (x) => x);
      await until(() => events.some((e) => e.kind === 'sent'));
      expect(events.find((e) => e.kind === 'sent')!.text).toBe(JSON.stringify(`typed ${SECRET}`));
      s.close();
      await until(() => states.at(-1) === 'closed');
    }
  });
});
