import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { ReflectionService } from '@grpc/reflection';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildMetadata, credentialsFor, findMethod, GrpcSession, listMethods, loadProtoFiles, parseGrpcUrl, reflect, validateMessage } from '../src/grpc/session';
import { Redactor } from '../src/security/redact';
import { TimelineEvent } from '../src/stream/websocket';
import { newRequest, parseRequest, serializeRequest } from '../src/model/schema';
import { extractOrigin } from '../src/security/hostTrust';

const WS = path.join(__dirname, 'fixtures', 'grpc');
const PROTO = { service: 'demo.Greeter', method: 'SayHello', protoFiles: ['protos/greeter.proto'], importPaths: ['protos'] };

let server: grpc.Server;
let plainServer: grpc.Server;
let port = 0;
let plainPort = 0;
let lastMeta: grpc.Metadata | undefined;

function impl() {
  return {
    SayHello: (call: grpc.ServerUnaryCall<{ person?: { firstName?: string }; mood?: string }, unknown>, cb: grpc.sendUnaryData<unknown>) => {
      lastMeta = call.metadata;
      if (call.request.person?.firstName === 'fail') {
        const md = new grpc.Metadata();
        md.set('x-debug-token', 'TRAILER-SECRET');
        cb({ code: grpc.status.INVALID_ARGUMENT, details: 'bad name', metadata: md });
        return;
      }
      call.sendMetadata(new grpc.Metadata());
      cb(null, { message: `Hello ${call.request.person?.firstName ?? ''}`, echoAuth: String(call.metadata.get('authorization')[0] ?? ''), big: '9007199254740993', mood: call.request.mood });
    },
    Count: (call: grpc.ServerWritableStream<{ to: number }, unknown>) => {
      for (let i = 1; i <= call.request.to; i++) call.write({ n: i });
      call.end();
    },
    Collect: (_call: unknown, cb: grpc.sendUnaryData<unknown>) => cb(null, { message: 'x' }),
  };
}

beforeAll(async () => {
  const def = protoLoader.loadSync(path.join(WS, 'protos', 'greeter.proto'), { includeDirs: [path.join(WS, 'protos')] });
  const pkg = grpc.loadPackageDefinition(def) as unknown as { demo: { Greeter: grpc.ServiceClientConstructor } };
  server = new grpc.Server();
  server.addService(pkg.demo.Greeter.service, impl());
  new ReflectionService(def).addToServer(server);
  port = await new Promise<number>((ok, ko) => server.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? ko(e) : ok(p))));
  // A second server WITHOUT reflection.
  plainServer = new grpc.Server();
  plainServer.addService(pkg.demo.Greeter.service, impl());
  plainPort = await new Promise<number>((ok, ko) => plainServer.bindAsync('127.0.0.1:0', grpc.ServerCredentials.createInsecure(), (e, p) => (e ? ko(e) : ok(p))));
});
afterAll(() => {
  server.forceShutdown();
  plainServer.forceShutdown();
});

function run(sess: (h: { onEvent: (e: TimelineEvent) => void; onState: (s: string) => void }) => GrpcSession, go: (s: GrpcSession) => void): Promise<TimelineEvent[]> {
  return new Promise((ok) => {
    const ev: TimelineEvent[] = [];
    const s = sess({ onEvent: (e) => ev.push(e), onState: (st) => st === 'closed' && setTimeout(() => ok(ev), 10) });
    go(s);
    setTimeout(() => ok(ev), 4000);
  });
}

describe('gRPC format', () => {
  it('round-trips and validates', () => {
    const r = newRequest('hello', 'GET', 'grpc://localhost:50051');
    r.protocol = 'grpc';
    r.grpc = { ...PROTO };
    r.body = { type: 'json', content: '{"person":{"firstName":"Ann"}}' };
    const text = serializeRequest(r);
    expect(parseRequest(text)).toEqual({ ...r, method: 'GET' });
    const bad = (extra: object) => () => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'x', url: 'grpc://h:1', protocol: 'grpc', ...extra }));
    expect(bad({})).toThrow('"grpc" must be an object with "service" and "method"');
    expect(bad({ grpc: { service: 'a b', method: 'M' } })).toThrow('"grpc.service" must be a name like helloworld.Greeter / SayHello');
    expect(bad({ grpc: { service: 'a', method: 'M', protoFiles: ['../x.proto'] } })).toThrow('"grpc.protoFiles" must be an array of workspace-relative paths');
    expect(bad({ grpc: { service: 'a', method: 'M' }, body: { type: 'text', content: 'x' } })).toThrow('grpc message must be body type json or none (got "text")');
    expect(() => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'x', url: 'u', grpc: {} }))).toThrow('"grpc" is only allowed with "protocol": "grpc"');
  });

  it('URLs and host-gate origins', () => {
    expect(parseGrpcUrl('grpc://h:5')).toEqual({ ok: true, value: { address: 'h:5', tls: false } });
    expect(parseGrpcUrl('grpcs://h')).toEqual({ ok: true, value: { address: 'h:443', tls: true } });
    expect(parseGrpcUrl('https://h').ok).toBe(false);
    expect(parseGrpcUrl('grpc://h:1/pkg.Svc/M').ok).toBe(false);
    expect(extractOrigin('grpcs://API.Example.com:443')).toEqual({ ok: true, origin: 'grpcs://api.example.com:443', hostname: 'api.example.com' });
    expect(extractOrigin('grpc://a:1')).not.toEqual(extractOrigin('grpcs://a:1'));
  });

  it('metadata: reserved keys skipped, -bin decoded', () => {
    const w: string[] = [];
    const md = buildMetadata([['Authorization', 'Bearer x'], ['grpc-timeout', '1S'], ['Content-Type', 'x'], ['trace-bin', Buffer.from([1, 2]).toString('base64')], ['Bad Key', 'v']], (m) => w.push(m));
    expect(md.get('authorization')).toEqual(['Bearer x']);
    expect(md.get('trace-bin')).toEqual([Buffer.from([1, 2])]);
    expect(md.get('grpc-timeout')).toEqual([]);
    expect(w).toHaveLength(3);
  });
});

describe('gRPC schema loading', () => {
  it('proto files with imports and well-known types; workspace escape refused', () => {
    const r = loadProtoFiles(WS, PROTO);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(listMethods(r.root)).toEqual([
      { service: 'demo.Greeter', method: 'SayHello', kind: 'unary' },
      { service: 'demo.Greeter', method: 'Count', kind: 'server streaming' },
      { service: 'demo.Greeter', method: 'Collect', kind: 'client streaming' },
    ]);
    expect(loadProtoFiles(WS, { ...PROTO, protoFiles: ['protos/missing.proto'] })).toEqual({ ok: false, error: 'proto file "protos/missing.proto" not found inside the workspace' });
    expect(loadProtoFiles(path.join(WS, 'protos', 'common'), PROTO).ok).toBe(false);
  });

  it('final audit: an import that is not inside the workspace is never read from the process cwd', () => {
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-proto-ws-'));
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-proto-out-'));
    fs.writeFileSync(path.join(outside, 'leak.proto'), 'syntax = "proto3"; package leak; message Secret { string x = 1; }');
    const rel = path.relative(process.cwd(), path.join(outside, 'leak.proto')).split(path.sep).join('/');
    fs.writeFileSync(path.join(ws, 'a.proto'), `syntax = "proto3"; package a; import "${rel}"; message M { leak.Secret s = 1; }`);
    const r = loadProtoFiles(ws, { service: '', method: '', protoFiles: ['a.proto'] });
    expect(r.ok).toBe(false);
  });

  it('validation warnings: unknown fields (nested) and type errors, never blocking', () => {
    const r = loadProtoFiles(WS, PROTO);
    if (!r.ok) throw new Error(r.error);
    const m = findMethod(r.root, 'demo.Greeter', 'SayHello');
    if (!m.ok) throw new Error(m.error);
    expect(validateMessage(m.value.requestType, { person: { firstName: 'a', first_name: 'b' }, mood: 'HAPPY' })).toEqual([]);
    expect(validateMessage(m.value.requestType, { persn: {}, person: { nick: 'x' } })).toEqual(['persn: no such field in HelloRequest (ignored)', 'person.nick: no such field in Person (ignored)']);
    expect(validateMessage(m.value.requestType, { mood: 'SAD' })).toEqual(['mood: "SAD" is not a Mood value (MOOD_UNSPECIFIED, HAPPY)']);
    expect(findMethod(r.root, 'demo.Greeter', 'Nope')).toEqual({ ok: false, error: 'method "Nope" not found in demo.Greeter (has: SayHello, Count, Collect)' });
    expect(findMethod(r.root, 'demo.Nope', 'X')).toEqual({ ok: false, error: 'service "demo.Nope" not found' });
  });

  it('server reflection lists services and resolves the schema; no-reflection server fails clearly', async () => {
    const t = { address: `127.0.0.1:${port}`, tls: false };
    const r = await reflect(t, credentialsFor(t, true), new grpc.Metadata(), 3000, 'demo.Greeter');
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.services).toEqual(['demo.Greeter']);
    expect(findMethod(r.root!, 'demo.Greeter', 'Count').ok).toBe(true);
    const t2 = { address: `127.0.0.1:${plainPort}`, tls: false };
    const n = await reflect(t2, credentialsFor(t2, true), new grpc.Metadata(), 3000, 'demo.Greeter');
    expect(n).toEqual({ ok: false, error: 'server reflection failed (UNIMPLEMENTED); add .proto files instead' }); // v1 then v1alpha both tried
  });
});

describe('gRPC calls (local server)', () => {
  const setup = () => {
    const r = loadProtoFiles(WS, PROTO);
    if (!r.ok) throw new Error(r.error);
    return r.root;
  };

  it('unary: metadata sent, response decoded (int64 as string, enum names), secrets masked', async () => {
    const root = setup();
    const m = findMethod(root, 'demo.Greeter', 'SayHello');
    if (!m.ok) throw new Error();
    const red = new Redactor();
    red.add('TOKEN-ABC');
    const t = { address: `127.0.0.1:${port}`, tls: false };
    const md = buildMetadata([['authorization', 'Bearer TOKEN-ABC'], ['x-tenant', 't1']], () => undefined);
    const ev = await run((h) => new GrpcSession(red, h), (s) => s.start(t, credentialsFor(t, true), m.value, { person: { firstName: 'Ann' }, mood: 'HAPPY' }, md, 3000));
    expect(lastMeta?.get('x-tenant')).toEqual(['t1']);
    expect(ev.map((e) => e.kind)).toEqual(['open', 'sent', 'info', 'received', 'close']);
    const got = JSON.parse(ev[3].text);
    expect(got).toEqual({ message: 'Hello Ann', echoAuth: 'Bearer <masked>', big: '9007199254740993', mood: 'HAPPY' });
    expect(ev[4].text).toBe('status OK (0)');
    expect(JSON.stringify(ev)).not.toContain('TOKEN-ABC');
  });

  it('error status with details; sensitive trailers masked', async () => {
    const root = setup();
    const m = findMethod(root, 'demo.Greeter', 'SayHello');
    if (!m.ok) throw new Error();
    const t = { address: `127.0.0.1:${port}`, tls: false };
    const ev = await run((h) => new GrpcSession(new Redactor(), h), (s) => s.start(t, credentialsFor(t, true), m.value, { person: { firstName: 'fail' } }, new grpc.Metadata(), 3000));
    const st = ev.find((e) => e.kind === 'error')!;
    expect(st.text).toBe('status INVALID_ARGUMENT (3): bad name');
    expect(ev.find((e) => e.kind === 'info' && e.text.startsWith('trailers'))!.text).toContain('x-debug-token: <masked>');
    expect(JSON.stringify(ev)).not.toContain('TRAILER-SECRET');
  });

  it('server streaming: every message, then status with count', async () => {
    const root = setup();
    const m = findMethod(root, 'demo.Greeter', 'Count');
    if (!m.ok) throw new Error();
    const t = { address: `127.0.0.1:${port}`, tls: false };
    const ev = await run((h) => new GrpcSession(new Redactor(), h), (s) => s.start(t, credentialsFor(t, true), m.value, { to: 3 }, new grpc.Metadata(), 3000));
    expect(ev.filter((e) => e.kind === 'received').map((e) => JSON.parse(e.text).n)).toEqual([1, 2, 3]);
    expect(ev.at(-1)!.text).toBe('status OK (0), 3 message(s)');
  });

  it('client streaming refused without sending; deadline exceeded reported; unreachable host reported', async () => {
    const root = setup();
    const c = findMethod(root, 'demo.Greeter', 'Collect');
    if (!c.ok) throw new Error();
    const t = { address: `127.0.0.1:${port}`, tls: false };
    const evs: TimelineEvent[] = [];
    new GrpcSession(new Redactor(), { onEvent: (e) => evs.push(e), onState: () => undefined }).start(t, credentialsFor(t, true), c.value, {}, new grpc.Metadata(), 1000);
    expect(evs).toHaveLength(1);
    expect(evs[0].text).toMatch(/client streaming; only unary and server-streaming.*Nothing was sent/);

    const m = findMethod(root, 'demo.Greeter', 'SayHello');
    if (!m.ok) throw new Error();
    const dead = { address: '127.0.0.1:1', tls: false };
    const ev = await run((h) => new GrpcSession(new Redactor(), h), (s) => s.start(dead, credentialsFor(dead, true), m.value, {}, new grpc.Metadata(), 1500));
    expect(ev.find((e) => e.kind === 'error')!.text).toMatch(/^status (UNAVAILABLE|DEADLINE_EXCEEDED)/);
  });

  it('a field of the wrong shape is a validation warning (protobufjs coerces leniently, so the editor shows warnings before invoking)', () => {
    const root = setup();
    const m = findMethod(root, 'demo.Greeter', 'SayHello');
    if (!m.ok) throw new Error();
    expect(validateMessage(m.value.requestType, { person: 'not an object' })).toEqual(['person: expected a JSON object for Person', 'message: .demo.HelloRequest.person: object expected']);
    expect(validateMessage(m.value.requestType, [1])).toEqual(['message: expected a JSON object for HelloRequest']);
  });
});

describe('gRPC connect preparation and host gate', () => {
  it('prepareStream accepts grpc/grpcs, applies auth as metadata, registers secrets; host gate sees grpc origins', async () => {
    const { prepareStream } = await import('../src/stream/prepare');
    const { TokenCache } = await import('../src/auth/oauth2');
    const { sendRequest } = await import('../src/http/send');
    const { collectUntrusted } = await import('../src/security/hostTrust');
    const r = newRequest('g', 'GET', 'grpcs://{{host}}:443');
    r.protocol = 'grpc';
    r.grpc = { service: 'a.B', method: 'C' };
    r.auth = { type: 'bearer', token: '{{API_TOKEN}}' };
    const red = new Redactor();
    const p = await prepareStream(r, [{ host: 'api.example.test', API_TOKEN: 'TOK-SECRET' }], { timeoutMs: 1000, redactor: red, cache: new TokenCache(), send: sendRequest });
    expect(p.ok).toBe(true);
    if (!p.ok) return;
    expect(p.value.url).toBe('grpcs://api.example.test:443');
    expect(p.value.headers).toContainEqual(['Authorization', 'Bearer TOK-SECRET']);
    expect(red.redact('x TOK-SECRET')).not.toContain('TOK-SECRET');
    const bad = await prepareStream({ ...r, url: 'https://x' }, [{ API_TOKEN: 't' }], { timeoutMs: 1000, redactor: red, cache: new TokenCache(), send: sendRequest });
    expect(bad).toMatchObject({ ok: false, error: 'Unsupported URL scheme "https:" for a gRPC request - use grpc:// (plaintext) or grpcs:// (TLS).' });
    expect(collectUntrusted([{ name: 'g', request: r }], [{ host: 'api.example.test' }], []).map((u) => u.origin)).toEqual(['grpcs://api.example.test:443']);
    expect(collectUntrusted([{ name: 'g', request: r }], [{ host: 'api.example.test' }], ['grpcs://api.example.test:443'])).toEqual([]);
  });
});
