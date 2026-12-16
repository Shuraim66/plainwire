import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as http2 from 'node:http2';
import * as grpc from '@grpc/grpc-js';
import * as protobuf from 'protobufjs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { channelOptions, credentialsFor, findMethod, GrpcSession, healthCheck, loadProtoFiles } from '../src/grpc/session';
import { prepareStream } from '../src/stream/prepare';
import { toGrpcurl } from '../src/grpc/grpcurl';
import { makeFileReader } from '../src/http/files';
import { Redactor } from '../src/security/redact';
import { TokenCache } from '../src/auth/oauth2';
import { parseRequest, serializeRequest, ApiRequest } from '../src/model/schema';
import type { TimelineEvent } from '../src/stream/websocket';

const WS = path.join(__dirname, 'fixtures', 'grpc');
const HEALTH = protobuf.parse(`syntax = "proto3"; package grpc.health.v1;
message HealthCheckRequest { string service = 1; }
message HealthCheckResponse { enum ServingStatus { UNKNOWN = 0; SERVING = 1; NOT_SERVING = 2; SERVICE_UNKNOWN = 3; } ServingStatus status = 1; }`).root;
const HReq = HEALTH.lookupType('grpc.health.v1.HealthCheckRequest');
const HRes = HEALTH.lookupType('grpc.health.v1.HealthCheckResponse');
const healthService: grpc.ServiceDefinition = {
  Check: {
    path: '/grpc.health.v1.Health/Check', requestStream: false, responseStream: false, originalName: 'Check',
    requestSerialize: (o: object) => Buffer.from(HReq.encode(HReq.fromObject(o)).finish()),
    requestDeserialize: (b: Buffer) => HReq.toObject(HReq.decode(b)),
    responseSerialize: (o: object) => Buffer.from(HRes.encode(HRes.fromObject(o)).finish()),
    responseDeserialize: (b: Buffer) => HRes.toObject(HRes.decode(b)),
  } as grpc.MethodDefinition<object, object>,
};

let dir: string;
let plainPort = 0;
let tlsPort = 0;
let noHealthPort = 0;
const servers: grpc.Server[] = [];
let lastPeerCN = '';

const greeter = (root: protobuf.Root) => {
  const m = findMethod(root, 'demo.Greeter', 'SayHello');
  if (!m.ok) throw new Error(m.error);
  const svc: grpc.ServiceDefinition = {
    SayHello: {
      path: '/demo.Greeter/SayHello', requestStream: false, responseStream: false, originalName: 'SayHello',
      requestSerialize: (o: object) => Buffer.from(m.value.requestType.encode(m.value.requestType.fromObject(o)).finish()),
      requestDeserialize: (b: Buffer) => m.value.requestType.toObject(m.value.requestType.decode(b)),
      responseSerialize: (o: object) => Buffer.from(m.value.responseType.encode(m.value.responseType.fromObject(o)).finish()),
      responseDeserialize: (b: Buffer) => m.value.responseType.toObject(m.value.responseType.decode(b)),
    } as grpc.MethodDefinition<object, object>,
  };
  return svc;
};

beforeAll(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-grpcx-'));
  fs.mkdirSync(path.join(dir, 'ws', 'certs'), { recursive: true });
  const o = (...a: string[]) => execFileSync('openssl', a, { cwd: dir, stdio: 'pipe' });
  o('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.crt', '-days', '2', '-subj', '/CN=Test CA');
  fs.writeFileSync(path.join(dir, 'san.ext'), 'subjectAltName=DNS:localhost,IP:127.0.0.1\n');
  o('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr', '-subj', '/CN=localhost');
  o('x509', '-req', '-in', 'server.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'server.crt', '-days', '2', '-extfile', 'san.ext');
  o('req', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ws/certs/client.key', '-out', 'client.csr', '-subj', '/CN=grpc-client');
  o('x509', '-req', '-in', 'client.csr', '-CA', 'ca.crt', '-CAkey', 'ca.key', '-CAcreateserial', '-out', 'ws/certs/client.crt', '-days', '2');
  o('pkey', '-in', 'ws/certs/client.key', '-aes256', '-out', 'ws/certs/client-enc.key', '-passout', 'pass:key-PASS-3');
  fs.copyFileSync(path.join(dir, 'ca.crt'), path.join(dir, 'ws', 'certs', 'ca.crt'));

  const r = loadProtoFiles(WS, { service: 'demo.Greeter', method: 'SayHello', protoFiles: ['protos/greeter.proto'], importPaths: ['protos'] });
  if (!r.ok) throw new Error(r.error);
  const impl = {
    SayHello: (call: grpc.ServerUnaryCall<{ person?: { firstName?: string } }, unknown>, cb: grpc.sendUnaryData<unknown>) => {
      const peer = (call as unknown as { getAuthContext?: () => { sslPeerCertificate?: { subject?: { CN?: string } } } }).getAuthContext?.();
      lastPeerCN = peer?.sslPeerCertificate?.subject?.CN ?? '';
      cb(null, { message: `Hello ${call.request.person?.firstName ?? ''}` });
    },
  };
  const statuses: Record<string, number> = { '': 1, 'demo.Greeter': 1, 'demo.Down': 2 };
  const health = { Check: (call: grpc.ServerUnaryCall<{ service: string }, unknown>, cb: grpc.sendUnaryData<unknown>) => ((call.request.service ?? '') in statuses ? cb(null, { status: statuses[call.request.service ?? ''] }) : cb({ code: grpc.status.NOT_FOUND, details: 'unknown service' })) };
  const mk = async (creds: grpc.ServerCredentials, withHealth = true) => {
    const s = new grpc.Server({ 'grpc.default_compression_algorithm': 0 });
    s.addService(greeter(r.root), impl);
    if (withHealth) s.addService(healthService, health);
    servers.push(s);
    return new Promise<number>((ok, ko) => s.bindAsync('127.0.0.1:0', creds, (e, p) => (e ? ko(e) : ok(p))));
  };
  plainPort = await mk(grpc.ServerCredentials.createInsecure());
  noHealthPort = await mk(grpc.ServerCredentials.createInsecure(), false);
  tlsPort = await mk(grpc.ServerCredentials.createSsl(fs.readFileSync(path.join(dir, 'ca.crt')), [{ private_key: fs.readFileSync(path.join(dir, 'server.key')), cert_chain: fs.readFileSync(path.join(dir, 'server.crt')) }], true));
}, 30000);
afterAll(() => { for (const s of servers) s.forceShutdown(); fs.rmSync(dir, { recursive: true, force: true }); });

function call(creds: grpc.ChannelCredentials, address: string, compression?: 'gzip' | 'deflate'): Promise<TimelineEvent[]> {
  const r = loadProtoFiles(WS, { service: 'demo.Greeter', method: 'SayHello', protoFiles: ['protos/greeter.proto'], importPaths: ['protos'] });
  if (!r.ok) throw new Error();
  const m = findMethod(r.root, 'demo.Greeter', 'SayHello');
  if (!m.ok) throw new Error();
  return new Promise((ok) => {
    const ev: TimelineEvent[] = [];
    new GrpcSession(new Redactor(), { onEvent: (e) => ev.push(e), onState: (st) => st === 'closed' && setTimeout(() => ok(ev), 10) })
      .start({ address, tls: address.startsWith('localhost') }, creds, m.value, { person: { firstName: 'Ann' } }, new grpc.Metadata(), 3000, compression);
  });
}

const grpcReq = (o: Record<string, unknown>): ApiRequest => parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'g', protocol: 'grpc', method: 'GET', url: `grpcs://localhost:${tlsPort}`, headers: [], body: { type: 'json', content: '{}' }, auth: { type: 'none' }, grpc: { service: 'demo.Greeter', method: 'SayHello' }, ...o }));
const prepOpts = (readFile?: ReturnType<typeof makeFileReader>) => ({ timeoutMs: 3000, redactor: new Redactor(), cache: new TokenCache(), send: async () => { throw new Error('no http'); }, readFile });

describe('gRPC compression', () => {
  it('format round-trips; channel option set; gzip/deflate calls succeed and the server sees grpc-encoding', async () => {
    const r = grpcReq({ grpc: { service: 'demo.Greeter', method: 'SayHello', compression: 'gzip' } });
    expect(JSON.parse(serializeRequest(r)).grpc.compression).toBe('gzip');
    expect(() => grpcReq({ grpc: { service: 'a', method: 'b', compression: 'br' } })).toThrow(/compression/);
    expect(channelOptions('deflate')['grpc.default_compression_algorithm']).toBe(1);
    expect(channelOptions()['grpc.default_compression_algorithm']).toBeUndefined();
    for (const c of ['gzip', 'deflate'] as const) {
      // grpc-js decompresses transparently and hides grpc-encoding from handlers, so check the wire with a raw HTTP/2 server.
      const seen: { enc?: string; flag?: number } = {};
      const raw = http2.createServer();
      raw.on('stream', (st, headers) => {
        seen.enc = String(headers['grpc-encoding'] ?? '');
        st.once('data', (d: Buffer) => { seen.flag = d[0]; });
        st.respond({ ':status': 200, 'content-type': 'application/grpc' }, { waitForTrailers: true });
        st.on('wantTrailers', () => st.sendTrailers({ 'grpc-status': '12', 'grpc-message': 'raw' }));
        st.end();
      });
      const rp = await new Promise<number>((ok) => raw.listen(0, '127.0.0.1', () => ok((raw.address() as { port: number }).port)));
      await call(grpc.credentials.createInsecure(), `127.0.0.1:${rp}`, c);
      raw.close();
      expect(seen).toEqual({ enc: c, flag: 1 });
      // And a real server answers normally.
      const ev = await call(grpc.credentials.createInsecure(), `127.0.0.1:${plainPort}`, c);
      expect(ev.find((e) => e.kind === 'received')?.text).toContain('Hello Ann');
    }
  });
});

describe('gRPC health check', () => {
  it('SERVING / NOT_SERVING / NOT_FOUND / UNIMPLEMENTED', async () => {
    const t = { address: `127.0.0.1:${plainPort}`, tls: false };
    const c = credentialsFor(t, true);
    expect(await healthCheck(t, c, new grpc.Metadata(), 3000)).toEqual({ ok: true, status: 'SERVING' });
    expect(await healthCheck(t, c, new grpc.Metadata(), 3000, 'demo.Down')).toEqual({ ok: true, status: 'NOT_SERVING' });
    expect(await healthCheck(t, c, new grpc.Metadata(), 3000, 'nope')).toMatchObject({ ok: false, error: 'NOT_FOUND: unknown service' });
    const t2 = { address: `127.0.0.1:${noHealthPort}`, tls: false };
    expect(await healthCheck(t2, credentialsFor(t2, true), new grpc.Metadata(), 3000)).toMatchObject({ ok: false, error: 'the server does not implement grpc.health.v1.Health' });
  });
});

describe('gRPC mTLS', () => {
  it('PEM cert + key + extra CA: handshake with verification ON, server sees the client CN', async () => {
    const p = await prepareStream(grpcReq({ settings: { clientCert: { cert: 'certs/client.crt', key: 'certs/client.key', ca: 'certs/ca.crt' } } }), [], prepOpts(makeFileReader(path.join(dir, 'ws'))));
    if (!p.ok) throw new Error(p.error);
    lastPeerCN = '';
    const ev = await call(credentialsFor({ address: `localhost:${tlsPort}`, tls: true }, true, p.value.tls), `localhost:${tlsPort}`);
    expect(ev.find((e) => e.kind === 'received')?.text).toContain('Hello Ann');
    expect(lastPeerCN).toBe('grpc-client');
  });
  it('encrypted key + passphrase works; the passphrase is registered as a secret', async () => {
    const red = new Redactor();
    const p = await prepareStream(grpcReq({ settings: { clientCert: { cert: 'certs/client.crt', key: 'certs/client-enc.key', ca: 'certs/ca.crt', passphrase: '{{pp}}' } } }), [{ pp: 'key-PASS-3' }], { ...prepOpts(makeFileReader(path.join(dir, 'ws'))), redactor: red });
    if (!p.ok) throw new Error(p.error);
    expect(red.redact('x key-PASS-3')).not.toContain('key-PASS-3');
    const ev = await call(credentialsFor({ address: `localhost:${tlsPort}`, tls: true }, true, p.value.tls), `localhost:${tlsPort}`);
    expect(ev.find((e) => e.kind === 'received')?.text).toContain('Hello Ann');
  });
  it('without a client cert the server refuses; PFX and missing reader are honest errors', async () => {
    const caOnly = { ca: fs.readFileSync(path.join(dir, 'ca.crt')) };
    const ev = await call(credentialsFor({ address: `localhost:${tlsPort}`, tls: true }, true, caOnly), `localhost:${tlsPort}`);
    expect(ev.some((e) => e.kind === 'error')).toBe(true);
    const pfx = await prepareStream(grpcReq({ settings: { clientCert: { pfx: 'certs/c.p12' } } }), [], prepOpts(makeFileReader(path.join(dir, 'ws'))));
    expect(pfx.ok ? '' : pfx.error).toMatch(/PKCS#12/);
    const nr = await prepareStream(grpcReq({ settings: { clientCert: { cert: 'certs/client.crt', key: 'certs/client.key' } } }), [], prepOpts());
    expect(nr.ok ? '' : nr.error).toMatch(/only be read when connecting from the editor/);
    // Other streaming protocols still refuse mTLS.
    const ws = await prepareStream(parseRequest(JSON.stringify({ kind: 'request', version: 1, name: 'w', protocol: 'websocket', method: 'GET', url: 'wss://localhost/x', headers: [], body: { type: 'none' }, auth: { type: 'none' }, settings: { clientCert: { cert: 'a', key: 'b' } } })), [], prepOpts());
    expect(ws.ok ? '' : ws.error).toMatch(/not supported for WebSocket/);
  });
});

describe('Copy as grpcurl', () => {
  it('builds flags, quotes, keeps {{vars}}, reports what cannot be expressed', () => {
    const s = toGrpcurl(grpcReq({ url: 'grpcs://api.test:443', headers: [{ name: 'X-Tenant', value: "it's {{t}}" }], auth: { type: 'bearer', token: '{{token}}' }, body: { type: 'json', content: '{"person":{"firstName":"Ann"}}' }, grpc: { service: 'demo.Greeter', method: 'SayHello', protoFiles: ['protos/greeter.proto'], importPaths: ['protos'], compression: 'gzip' }, settings: { verifySsl: false, timeoutMs: 2500, clientCert: { cert: 'c.crt', key: 'c.key' } } }));
    expect(s).toBe(`# grpcurl has no request compression flag (gzip not applied)
grpcurl -insecure -cert c.crt -key c.key -max-time 3 -import-path protos -proto protos/greeter.proto -H 'x-tenant: it'\\''s {{t}}' -H 'authorization: Bearer {{token}}' -d '{"person":{"firstName":"Ann"}}' api.test:443 demo.Greeter/SayHello`);
    expect(toGrpcurl(grpcReq({ url: 'grpc://localhost:50051', auth: { type: 'basic', username: 'u', password: 'p' } }))).toBe('# basic auth not included; add an authorization header with -H\ngrpcurl -plaintext localhost:50051 demo.Greeter/SayHello');
  });
});
