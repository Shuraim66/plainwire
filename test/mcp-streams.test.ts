/* eslint-disable @typescript-eslint/no-explicit-any */
// MCP streaming tools: open_stream / stream_send / stream_read / stream_close /
// list_streams for WebSocket, SSE, Socket.IO and gRPC (unary, server, client,
// bidi). Planted secrets must never appear in any tool result; the host gate
// covers the connect URL and every SSE redirect hop; paths stay inside the
// requests folder; session limits (count, events, idle, lifetime) hold.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as http from 'node:http';
import { PassThrough } from 'node:stream';
import { WebSocketServer } from 'ws';
import { Server as SioServer } from 'socket.io';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { McpServer, parseArgs } from '../src/mcp/server';
import { PlainwireTools, TOOL_DEFS } from '../src/mcp/tools';
import type { StreamLimits } from '../src/mcp/streams';

const SECRET = 'sk-STREAM-PLANTED-7a6b5c4d3e';
const ENV_SECRET = 'envpw-STREAM-PLANTED-99zz';
const MSG_SECRET = 'msgsecret-STREAM-PLANTED-42';
const GRPC_PROTOS = path.join(__dirname, 'fixtures', 'grpc', 'protos');

let httpSrv: http.Server;
let wss: WebSocketServer;
let sioHttp: http.Server;
let sio: SioServer;
let grpcSrv: grpc.Server;
let httpBase = '';
let wsUrl = '';
let sioUrl = '';
let grpcUrl = '';
let root = '';
let wsConnections = 0;

function req(name: string, over: Record<string, unknown>) {
  return JSON.stringify({ kind: 'request', version: 1, name, method: 'GET', url: '', params: [], headers: [], body: { type: 'none' }, auth: { type: 'none' }, ...over });
}

beforeAll(async () => {
  // HTTP: SSE endpoints.
  httpSrv = http.createServer((q, s) => {
    if (q.url === '/sse') {
      s.writeHead(200, { 'content-type': 'text/event-stream' });
      s.write(`event: hello\nid: 1\ndata: auth=${q.headers.authorization ?? ''}\n\n`);
      let n = 0;
      const t = setInterval(() => {
        n++;
        s.write(`data: tick ${n}\n\n`);
        if (n >= 3) { clearInterval(t); s.end(); }
      }, 20);
      return;
    }
    if (q.url === '/sse-flood') {
      s.writeHead(200, { 'content-type': 'text/event-stream' });
      for (let i = 0; i < 50; i++) s.write(`data: e${i} ${SECRET}\n\n`);
      s.end();
      return;
    }
    if (q.url === '/sse-redirect-out') { s.writeHead(302, { location: 'http://example.invalid/sse' }); s.end(); return; }
    if (q.url === '/sse-redirect-in') { s.writeHead(302, { location: '/sse' }); s.end(); return; }
    if (q.url === '/sse-hang') { s.writeHead(200, { 'content-type': 'text/event-stream' }); s.write(': open\n\n'); return; }
    s.writeHead(404); s.end();
  });
  await new Promise<void>((r) => httpSrv.listen(0, '127.0.0.1', () => r()));
  httpBase = `http://127.0.0.1:${(httpSrv.address() as { port: number }).port}`;

  // WebSocket: greets with the Authorization header it got, echoes messages.
  wss = new WebSocketServer({ port: 0, host: '127.0.0.1' });
  wss.on('connection', (ws, rq) => {
    wsConnections++;
    ws.send(`welcome ${rq.headers.authorization ?? ''}`);
    ws.on('message', (d) => ws.send(`echo ${String(d)}`));
  });
  await new Promise<void>((r) => wss.once('listening', () => r()));
  wsUrl = `ws://127.0.0.1:${(wss.address() as { port: number }).port}`;

  // Socket.IO
  sioHttp = http.createServer();
  sio = new SioServer(sioHttp);
  sio.on('connection', (sock) => {
    sock.emit('welcome', { auth: sock.handshake.headers.authorization ?? null });
    sock.onAny((ev: string, ...args: unknown[]) => sock.emit('echo', ev, ...args));
  });
  await new Promise<void>((r) => sioHttp.listen(0, '127.0.0.1', () => r()));
  sioUrl = `http://127.0.0.1:${(sioHttp.address() as { port: number }).port}`;

  // gRPC (proto files, no reflection needed).
  const def = protoLoader.loadSync(path.join(GRPC_PROTOS, 'greeter.proto'), { includeDirs: [GRPC_PROTOS] });
  const pkg = grpc.loadPackageDefinition(def) as unknown as { demo: { Greeter: grpc.ServiceClientConstructor } };
  grpcSrv = new grpc.Server();
  grpcSrv.addService(pkg.demo.Greeter.service, {
    SayHello: (call: grpc.ServerUnaryCall<any, unknown>, cb: grpc.sendUnaryData<unknown>) => cb(null, { message: `Hello ${call.request.person?.firstName ?? ''}`, echoAuth: String(call.metadata.get('authorization')[0] ?? '') }),
    Count: (call: grpc.ServerWritableStream<{ to: number }, unknown>) => { for (let i = 1; i <= call.request.to; i++) call.write({ n: i }); call.end(); },
    Collect: (call: grpc.ServerReadableStream<{ to: number }, unknown>, cb: grpc.sendUnaryData<unknown>) => {
      let sum = 0;
      call.on('data', (m: { to?: number }) => { sum += m.to ?? 0; });
      call.on('end', () => cb(null, { message: `sum ${sum}`, echoAuth: String(call.metadata.get('authorization')[0] ?? '') }));
    },
    Chat: (call: grpc.ServerDuplexStream<{ to: number }, unknown>) => { call.on('data', (m: { to: number }) => call.write({ n: m.to * 10 })); call.on('end', () => call.end()); },
  });
  const gport = await new Promise<number>((ok, ko) => grpcSrv.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? ko(e) : ok(p))));
  grpcUrl = `grpc://127.0.0.1:${gport}`;

  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-mcp-streams-'));
  const api = path.join(root, 'plainwire');
  fs.mkdirSync(path.join(api, 'rt'), { recursive: true });
  fs.cpSync(GRPC_PROTOS, path.join(root, 'protos'), { recursive: true });
  fs.writeFileSync(path.join(root, '.env'), `TOKEN=${SECRET}\nMSG_SECRET=${MSG_SECRET}\n`);
  fs.writeFileSync(path.join(api, 'environments.json'), JSON.stringify({ kind: 'environments', version: 1, environments: { dev: { ws: wsUrl, http: httpBase, password: ENV_SECRET } } }));
  const bearer = { type: 'bearer', token: '{{TOKEN}}' };
  const w = (f: string, o: Record<string, unknown>) => fs.writeFileSync(path.join(api, f), req(path.basename(f, '.json'), o));
  w('rt/ws.json', { protocol: 'websocket', url: '{{ws}}/chat', auth: bearer });
  w('rt/ws-out.json', { protocol: 'websocket', url: 'wss://example.invalid/chat?k={{TOKEN}}', auth: bearer });
  w('rt/ws-allowed.json', { protocol: 'websocket', url: 'ws://allowed.invalid/chat', auth: bearer });
  w('rt/ws-missing.json', { protocol: 'websocket', url: '{{ws}}/{{nope}}' });
  w('rt/sse.json', { protocol: 'sse', url: '{{http}}/sse', auth: bearer });
  w('rt/sse-flood.json', { protocol: 'sse', url: '{{http}}/sse-flood' });
  w('rt/sse-hang.json', { protocol: 'sse', url: '{{http}}/sse-hang' });
  w('rt/sse-redirect-out.json', { protocol: 'sse', url: '{{http}}/sse-redirect-out', auth: bearer });
  w('rt/sse-redirect-in.json', { protocol: 'sse', url: '{{http}}/sse-redirect-in', auth: bearer });
  w('rt/sio.json', { protocol: 'socketio', url: sioUrl, auth: bearer, socketio: { event: 'chat' } });
  const g = (method: string, body?: string) => ({ protocol: 'grpc', url: grpcUrl, auth: bearer, grpc: { service: 'demo.Greeter', method, protoFiles: ['protos/greeter.proto'], importPaths: ['protos'] }, body: body ? { type: 'json', content: body } : { type: 'none' } });
  w('rt/g-unary.json', g('SayHello', '{"person":{"firstName":"Ada"}}'));
  w('rt/g-server.json', g('Count', '{"to":3}'));
  w('rt/g-client.json', g('Collect', '{"to":1}'));
  w('rt/g-bidi.json', g('Chat', '{"to":1}'));
  w('rt/g-out.json', { ...g('SayHello'), url: 'grpc://example.invalid:443' });
  w('rt/http.json', { url: '{{http}}/sse' });
  fs.writeFileSync(path.join(root, 'outside.json'), req('outside', { protocol: 'websocket', url: wsUrl }));
  fs.mkdirSync(path.join(root, '.plainwire'));
  fs.writeFileSync(path.join(root, '.plainwire', 'mcp.json'), JSON.stringify({ allowedHosts: ['ws://allowed.invalid'] }));
});

afterAll(async () => {
  httpSrv.closeAllConnections?.();
  httpSrv.close();
  wss.close();
  sio.close();
  sioHttp.close();
  grpcSrv.forceShutdown();
  fs.rmSync(root, { recursive: true, force: true });
});

const mk = (limits?: Partial<StreamLimits>) => new PlainwireTools({ ...parseArgs(['--workspace', root, '--env', 'dev']), streamLimits: limits, timeoutMs: 3000 });
function caller(t: PlainwireTools) {
  return async (name: string, args: Record<string, unknown> = {}) => {
    const r = await t.call(name, args);
    for (const s of [SECRET, ENV_SECRET, MSG_SECRET]) expect(r.text).not.toContain(s);
    return { ...r, json: JSON.parse(r.text) };
  };
}
const texts = (evs: any[]) => evs.map((e) => e.text).join('\n');
async function readUntil(call: ReturnType<typeof caller>, id: string, pred: (all: any[]) => boolean, all: any[] = []) {
  for (let i = 0; i < 30 && !pred(all); i++) {
    const r = await call('stream_read', { sessionId: id, waitMs: 300 });
    all.push(...r.json.events);
    if (r.json.state === 'closed' && !r.json.more && pred(all) === false && i > 3) break;
  }
  return all;
}

describe('MCP streaming: discovery', () => {
  it('tools/list includes the five stream tools with schemas; run_request points to open_stream', async () => {
    const names = TOOL_DEFS.map((t) => t.name);
    for (const n of ['open_stream', 'stream_send', 'stream_read', 'stream_close', 'list_streams']) expect(names).toContain(n);
    const t = mk();
    const inp = new PassThrough(); const out = new PassThrough();
    new McpServer(t).serve(inp, out);
    const lines: any[] = [];
    out.on('data', (c) => String(c).split('\n').filter(Boolean).forEach((l) => lines.push(JSON.parse(l))));
    inp.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } }) + '\n');
    inp.write(JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }) + '\n');
    await new Promise((r) => setTimeout(r, 100));
    expect(lines[0].result.instructions).toMatch(/open_stream/);
    expect(lines[1].result.tools.map((x: any) => x.name)).toContain('stream_read');
    const c = caller(t);
    expect((await c('run_request', { path: 'rt/ws.json' })).json.error).toMatch(/open_stream/);
  });

  it('README documents every MCP tool and no longer says streams are unsupported', () => {
    const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8');
    for (const t of TOOL_DEFS) expect(readme).toContain('`' + t.name + '`');
    expect(readme).not.toMatch(/Not yet over MCP: WebSocket/);
  });
});

describe('MCP streaming: WebSocket', () => {
  it('opens, receives, sends with {{vars}}, reads by cursor, closes; secrets masked everywhere', async () => {
    const t = mk(); const c = caller(t);
    const o = await c('open_stream', { path: 'rt/ws.json' });
    expect(o.isError).toBe(false);
    expect(o.json.sessionId).toMatch(/^pws_/);
    expect(o.json.protocol).toBe('websocket');
    const all = await readUntil(c, o.json.sessionId, (a) => /welcome/.test(texts([...o.json.events, ...a])));
    const first = [...o.json.events, ...all];
    expect(texts(first)).toMatch(/welcome <masked>/);
    expect(texts(first)).not.toContain(SECRET);
    // Agent-written messages cannot pull secrets (.env values, secret-looking names) into the wire.
    const refused = await c('stream_send', { sessionId: o.json.sessionId, message: 'hi {{MSG_SECRET}} and {{TOKEN}}' });
    expect(refused.json.error).toMatch(/\{\{MSG_SECRET\}\}, \{\{TOKEN\}\} are secrets/);
    expect((await c('stream_send', { sessionId: o.json.sessionId, message: '{{password}}' })).json.error).toMatch(/is a secret/);
    const s = await c('stream_send', { sessionId: o.json.sessionId, message: 'hi {{http}}' });
    expect(s.json.sent).toBe(true);
    const echo = await readUntil(c, o.json.sessionId, (a) => /echo hi/.test(texts(a)));
    expect(texts(echo)).toContain(`echo hi ${httpBase}`);
    expect(texts(echo)).not.toContain('{{http}}');
    // Re-read from cursor 0: everything still there, still masked.
    const again = await c('stream_read', { sessionId: o.json.sessionId, after: 0, max: 500 });
    expect(again.json.events.length).toBeGreaterThan(3);
    expect(again.json.events[0].seq).toBe(1);
    const l = await c('list_streams');
    expect(l.json.sessions).toHaveLength(1);
    expect(l.json.limits.maxSessions).toBe(8);
    const cl = await c('stream_close', { sessionId: o.json.sessionId });
    expect(cl.json.closed).toBe(true);
    expect((await c('stream_read', { sessionId: o.json.sessionId })).json.error).toMatch(/Unknown or expired/);
    expect(t.streams.size).toBe(0);
  });

  it('stream_read cursor past the last event is clamped: nothing unread is skipped, counts stay right, close returns the unread', async () => {
    const t = mk(); const c = caller(t);
    const o = await c('open_stream', { path: 'rt/ws.json' });
    const id = o.json.sessionId;
    await readUntil(c, id, (a) => /welcome/.test(texts([...o.json.events, ...a])));
    const last = (await c('list_streams')).json.sessions[0].events;
    // Far past the end, with a wait: returns no events, reports the clamp, does not move the cursor.
    const far = await c('stream_read', { sessionId: id, after: last + 1000, waitMs: 50 });
    expect(far.json.events).toEqual([]);
    expect(far.json.nextCursor).toBe(last);
    expect(far.json.cursorClamped).toMatchObject({ requested: last + 1000, lastSeq: last });
    expect(far.json.missed).toBe(0);
    // New events after the bogus read are still unread and readable without "after".
    expect((await c('stream_send', { sessionId: id, message: 'after-clamp' })).json.sent).toBe(true);
    const unreadNow = async () => (await c('list_streams')).json.sessions[0].unread;
    for (let i = 0; i < 40 && (await c('list_streams')).json.sessions[0].events < last + 2; i++) await new Promise((r) => setTimeout(r, 50));
    expect(await unreadNow()).toBeGreaterThan(0);
    // An explicit far cursor again must not swallow them either.
    await c('stream_read', { sessionId: id, after: 1e12 });
    const n = await unreadNow();
    expect(n).toBeGreaterThan(0);
    // Close returns exactly the unread events.
    const cl = await c('stream_close', { sessionId: id });
    expect(cl.json.unread).toBeGreaterThanOrEqual(n);
    expect(texts(cl.json.unreadEvents)).toContain('echo after-clamp');
    expect(cl.json.unreadEvents.length).toBe(cl.json.unread);
  });

  it('host gate: a non-allowlisted host is refused before any connection; nothing echoes the URL secret', async () => {
    const c = caller(mk());
    const before = wsConnections;
    const r = await c('open_stream', { path: 'rt/ws-out.json' });
    expect(r.isError).toBe(true);
    expect(r.json.error).toMatch(/Refused \(host gate\)/);
    expect(r.json.error).toMatch(/wss:\/\/example\.invalid/);
    expect(wsConnections).toBe(before);
  });

  it('host gate: an origin in .plainwire/mcp.json allowedHosts passes the gate (then fails DNS, not the gate)', async () => {
    const c = caller(mk());
    const r = await c('open_stream', { path: 'rt/ws-allowed.json', waitMs: 3000 });
    expect(r.isError).toBe(false);
    expect(texts(r.json.events)).not.toMatch(/host gate/);
    await c('stream_close', { sessionId: r.json.sessionId });
  });

  it('unresolved variables: not connected', async () => {
    const r = await caller(mk())('open_stream', { path: 'rt/ws-missing.json' });
    expect(r.json.error).toMatch(/Unresolved variables: \{\{nope\}\}/);
  });

  it('send errors: unresolved var, gRPC-only end, unknown session', async () => {
    const t = mk(); const c = caller(t);
    const o = await c('open_stream', { path: 'rt/ws.json' });
    expect((await c('stream_send', { sessionId: o.json.sessionId, message: '{{nope}}' })).json.error).toMatch(/unresolved \{\{nope\}\}/);
    expect((await c('stream_send', { sessionId: o.json.sessionId, message: 'x', end: true })).json.error).toMatch(/only for gRPC/);
    expect((await c('stream_send', { sessionId: 'pws_nope', message: 'x' })).json.error).toMatch(/Unknown or expired/);
    expect((await c('stream_send', { message: 'x' })).json.error).toMatch(/sessionId is required/);
    await c('stream_close', { sessionId: o.json.sessionId });
  });
});

describe('MCP streaming: stream_send JSON messages', () => {
  it('WebSocket: object / array / json param are serialized; Bets-style {"action":"subscribe"} echoes as JSON text', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/ws.json' });
    const id = o.json.sessionId;
    const r1 = await c('stream_send', { sessionId: id, message: { action: 'subscribe', channel: 'odds' } });
    expect(r1.isError).toBe(false);
    expect(r1.json.sent).toBe(true);
    await c('stream_send', { sessionId: id, message: [1, 'two'] });
    await c('stream_send', { sessionId: id, json: { action: 'unsubscribe', at: '{{http}}' } });
    const all = await readUntil(c, id, (a) => /echo {"action":"unsubscribe"/.test(texts(a)));
    const t = texts(all);
    expect(t).toContain('echo {"action":"subscribe","channel":"odds"}');
    expect(t).toContain('echo [1,"two"]');
    expect(t).toContain(`echo {"action":"unsubscribe","at":"${httpBase}"}`);
    await c('stream_close', { sessionId: id });
  });

  it('secret variables refused in object values (nested) and in the json param; bad shapes rejected', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/ws.json' });
    const id = o.json.sessionId;
    expect((await c('stream_send', { sessionId: id, message: { action: 'auth', token: '{{TOKEN}}' } })).json.error).toMatch(/\{\{TOKEN\}\} is a secret/);
    expect((await c('stream_send', { sessionId: id, message: { a: { b: ['{{MSG_SECRET}}'] } } })).json.error).toMatch(/is a secret/);
    expect((await c('stream_send', { sessionId: id, json: { p: '{{password}}' } })).json.error).toMatch(/is a secret/);
    expect((await c('stream_send', { sessionId: id, message: 'x', json: { a: 1 } })).json.error).toMatch(/not both/);
    expect((await c('stream_send', { sessionId: id, message: 5 })).json.error).toMatch(/string, a JSON object or a JSON array/);
    expect((await c('stream_send', { sessionId: id, message: 'x', json: true })).json.error).toMatch(/only for Socket\.IO/);
    expect((await c('stream_send', { sessionId: id, json: 'x' })).json.error).toMatch(/json must be/);
    await c('stream_close', { sessionId: id });
  });

  it('Socket.IO: object message / json param sent as JSON payload; arrays too', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/sio.json', waitMs: 3000 });
    const id = o.json.sessionId;
    expect((await c('stream_send', { sessionId: id, event: 'ping2', message: { action: 'subscribe' } })).json.sent).toBe(true);
    expect((await c('stream_send', { sessionId: id, event: 'ping2', json: ['a', 2] })).json.sent).toBe(true);
    expect((await c('stream_send', { sessionId: id, event: 'ping2', json: { k: '{{TOKEN}}' } })).json.error).toMatch(/is a secret/);
    const e = await readUntil(c, id, (a) => a.filter((x) => x.event === 'echo').length >= 2);
    const echoes = e.filter((x) => x.event === 'echo').map((x) => x.text).join('\n');
    expect(echoes).toMatch(/"action":\s*"subscribe"/);
    expect(echoes).toMatch(/\[\s*"a",\s*2\s*\]/);
    await c('stream_close', { sessionId: id });
  });

  it('gRPC: json param works as the message; arrays refused', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/g-client.json', waitMs: 3000 });
    const id = o.json.sessionId;
    expect((await c('stream_send', { sessionId: id, json: { to: 2 } })).json.sent).toBe(true);
    expect((await c('stream_send', { sessionId: id, message: [1] })).json.error).toMatch(/arrays are not request messages/);
    expect((await c('stream_send', { sessionId: id, json: { to: '{{TOKEN}}' } })).json.error).toMatch(/is a secret/);
    await c('stream_send', { sessionId: id, message: { to: 3 }, end: true });
    const all = await readUntil(c, id, (a) => /status OK/.test(texts(a)));
    expect(texts(all)).toMatch(/sum 6/);
  });
});

describe('MCP streaming: path containment', () => {
  it('refuses paths outside the requests folder, absolute paths, environments.json, symlinks out, and HTTP requests', async () => {
    const c = caller(mk());
    expect((await c('open_stream', { path: '../outside.json' })).json.error).toMatch(/outside the requests folder/);
    expect((await c('open_stream', { path: path.join(root, 'outside.json') })).json.error).toMatch(/relative/);
    expect((await c('open_stream', { path: 'environments.json' })).json.error).toMatch(/request \.json/);
    const link = path.join(root, 'plainwire', 'link.json');
    try { fs.symlinkSync(path.join(root, 'outside.json'), link); } catch { /* no symlinks */ }
    if (fs.existsSync(link)) expect((await c('open_stream', { path: 'link.json' })).json.error).toMatch(/outside the requests folder/);
    expect((await c('open_stream', { path: 'rt/http.json' })).json.error).toMatch(/run_request/);
  });
});

describe('MCP streaming: SSE', () => {
  it('receives named events and data; auth echoed by the server is masked; SSE send is refused', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/sse.json' });
    const id = o.json.sessionId;
    expect((await c('stream_send', { sessionId: id, message: 'x' })).json.error).toMatch(/receive-only/);
    const all = await readUntil(c, id, (a) => /tick 3/.test(texts([...o.json.events, ...a])));
    const evs = [...o.json.events, ...all];
    expect(evs.find((e) => e.event === 'hello')?.id).toBe('1');
    expect(texts(evs)).toMatch(/tick 3/);
    expect(texts(evs)).toMatch(/auth=<masked>/);
    await c('stream_close', { sessionId: id });
  });

  it('every redirect hop is gated: off-host redirect refused, same-host redirect followed', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/sse-redirect-out.json', waitMs: 3000 });
    const out = await readUntil(c, o.json.sessionId, (a) => /host gate/.test(texts([...o.json.events, ...a])));
    expect(texts([...o.json.events, ...out])).toMatch(/Refused \(host gate\).*example\.invalid/);
    expect((await c('stream_read', { sessionId: o.json.sessionId })).json.state).toBe('closed');
    const i = await c('open_stream', { path: 'rt/sse-redirect-in.json', waitMs: 3000 });
    const ins = await readUntil(c, i.json.sessionId, (a) => /tick 1/.test(texts([...i.json.events, ...a])));
    expect(texts([...i.json.events, ...ins])).toMatch(/Redirect 302/);
  });

  it('event cap: oldest events dropped and counted; event text capped; secrets in data masked', async () => {
    const c = caller(mk({ maxEvents: 10, maxEventText: 6 }));
    const o = await c('open_stream', { path: 'rt/sse-flood.json', waitMs: 3000 });
    await new Promise((r) => setTimeout(r, 300));
    const r = await c('stream_read', { sessionId: o.json.sessionId, after: 0, max: 100 });
    expect(r.json.dropped).toBeGreaterThan(30);
    expect(r.json.missed).toBeGreaterThan(30);
    expect(r.json.events.length).toBeLessThanOrEqual(10);
    expect(r.json.events.every((e: any) => e.text.length <= 6)).toBe(true);
    expect(r.json.events.some((e: any) => e.truncated)).toBe(true);
  });
});

describe('MCP streaming: Socket.IO', () => {
  it('connects with auth, receives, emits to the default and a named event; JSON payloads', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/sio.json', waitMs: 3000 });
    expect(o.json.state).toBe('open');
    const id = o.json.sessionId;
    const w = await readUntil(c, id, (a) => /welcome/.test(JSON.stringify([...o.json.events, ...a])));
    expect(JSON.stringify([...o.json.events, ...w])).toMatch(/auth.*<masked>/);
    expect((await c('stream_send', { sessionId: id, event: '{{TOKEN}}', message: 'x' })).json.error).toMatch(/is a secret/);
    await c('stream_send', { sessionId: id, message: { a: 1 } });
    await c('stream_send', { sessionId: id, event: 'ping2', message: 'plain' });
    const e = await readUntil(c, id, (a) => a.filter((x) => x.event === 'echo').length >= 2);
    const echoes = e.filter((x) => x.event === 'echo').map((x) => x.text).join('\n');
    expect(echoes).toMatch(/chat/);
    expect(echoes).toMatch(/ping2/);
    expect((await c('stream_send', { sessionId: id, event: 'connect', message: 'x' })).json.error).toMatch(/reserved/);
    await c('stream_close', { sessionId: id });
  });
});

describe('MCP streaming: gRPC', () => {
  it('unary: one response; bearer echoed in the response is masked', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/g-unary.json', waitMs: 3000 });
    const all = await readUntil(c, o.json.sessionId, (a) => /status OK/.test(texts([...o.json.events, ...a])));
    const t = texts([...o.json.events, ...all]);
    expect(t).toMatch(/Hello Ada/);
    expect(t).toMatch(/status OK/);
    expect((await c('stream_send', { sessionId: o.json.sessionId, message: {} })).json.error).toMatch(/not (client|open)|is closed/);
  });

  it('server streaming', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/g-server.json', message: { to: 4 }, waitMs: 3000 });
    const all = await readUntil(c, o.json.sessionId, (a) => /status OK/.test(texts([...o.json.events, ...a])));
    const recv = [...o.json.events, ...all].filter((e) => e.kind === 'received');
    expect(recv).toHaveLength(4);
  });

  it('client streaming: send more, end, get the sum; secret vars refused in agent messages', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/g-client.json', waitMs: 3000 });
    expect(o.json.state).toBe('open');
    expect(o.json.clientStream).toBe(true);
    const id = o.json.sessionId;
    await c('stream_send', { sessionId: id, message: { to: 2 } });
    expect((await c('stream_send', { sessionId: id, message: '{"to": "{{TOKEN}}"}' })).json.error).toMatch(/is a secret/);
    await c('stream_send', { sessionId: id, message: '{"to": 3}', end: true });
    const all = await readUntil(c, id, (a) => /status OK/.test(texts(a)));
    expect(texts(all)).toMatch(/sum 6/);
    expect((await c('stream_send', { sessionId: id, message: 'nope' })).json.error).toBeTruthy();
  });

  it('bidi streaming: each message answered', async () => {
    const c = caller(mk());
    const o = await c('open_stream', { path: 'rt/g-bidi.json', waitMs: 3000 });
    const id = o.json.sessionId;
    await c('stream_send', { sessionId: id, message: { to: 2 } });
    const mid = await readUntil(c, id, (a) => a.filter((e) => e.kind === 'received').length >= 2);
    expect(texts(mid)).toMatch(/"n": 20/);
    await c('stream_send', { sessionId: id, end: true });
    const fin = await readUntil(c, id, (a) => /status OK/.test(texts(a)));
    expect(texts(fin)).toMatch(/status OK/);
  });

  it('host gate refuses a non-allowlisted gRPC target', async () => {
    const r = await caller(mk())('open_stream', { path: 'rt/g-out.json' });
    expect(r.json.error).toMatch(/Refused \(host gate\).*grpc:\/\/example\.invalid/);
  });

  it('message is only accepted for gRPC on open', async () => {
    expect((await caller(mk())('open_stream', { path: 'rt/ws.json', message: 'x' })).json.error).toMatch(/only used when opening a gRPC/);
  });
});

describe('MCP streaming: limits and lifecycle', () => {
  it('max sessions: refuses when all are live; a closed one is evicted to make room', async () => {
    const t = mk({ maxSessions: 2 }); const c = caller(t);
    const a = await c('open_stream', { path: 'rt/sse-hang.json', waitMs: 2000 });
    const b = await c('open_stream', { path: 'rt/sse-hang.json', waitMs: 2000 });
    expect(a.json.state).toBe('open');
    expect((await c('open_stream', { path: 'rt/sse-hang.json' })).json.error).toMatch(/Too many open stream sessions \(max 2\)/);
    // Server-ended stream: its session stays readable but no longer counts once closed and a new one is needed.
    await c('stream_close', { sessionId: b.json.sessionId });
    const f = await c('open_stream', { path: 'rt/sse.json', waitMs: 2000 });
    await readUntil(c, f.json.sessionId, (x) => /tick 3/.test(texts(x)));
    await new Promise((r) => setTimeout(r, 100));
    const g = await c('open_stream', { path: 'rt/sse-hang.json', waitMs: 2000 });
    expect(g.isError).toBe(false);
    expect(t.streams.size).toBe(2);
    t.streams.disposeAll();
    expect(t.streams.size).toBe(0);
  });

  it('idle expiry closes and forgets a session', async () => {
    const t = mk({ idleMs: 150 }); const c = caller(t);
    const o = await c('open_stream', { path: 'rt/sse-hang.json', waitMs: 2000 });
    await new Promise((r) => setTimeout(r, 300));
    expect((await c('stream_read', { sessionId: o.json.sessionId })).json.error).toMatch(/Unknown or expired/);
    expect(t.streams.size).toBe(0);
  });

  it('lifetime limit closes the connection but keeps events readable', async () => {
    const t = mk({ maxLifetimeMs: 200 }); const c = caller(t);
    const o = await c('open_stream', { path: 'rt/ws.json', waitMs: 2000 });
    const all = await readUntil(c, o.json.sessionId, (a) => a.some((e) => e.kind === 'close'));
    expect(texts(all)).toMatch(/lifetime limit/);
    const r = await c('stream_read', { sessionId: o.json.sessionId });
    expect(r.json.state).toBe('closed');
    expect(r.json.closedReason).toBe('lifetime limit');
  });

  it('read waitMs is capped and returns early on a new event', async () => {
    const c = caller(mk({ maxWaitMs: 200 }));
    const o = await c('open_stream', { path: 'rt/sse-hang.json', waitMs: 2000 });
    const t0 = Date.now();
    const r = await c('stream_read', { sessionId: o.json.sessionId, waitMs: 60_000 });
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(r.json.events).toEqual([]);
  });

  it('stdin end closes every session', async () => {
    const t = mk();
    const inp = new PassThrough(); const out = new PassThrough();
    new McpServer(t).serve(inp, out);
    await caller(t)('open_stream', { path: 'rt/sse-hang.json', waitMs: 2000 });
    expect(t.streams.size).toBe(1);
    inp.end();
    await new Promise((r) => setTimeout(r, 50));
    expect(t.streams.size).toBe(0);
  });
});
