/**
 * gRPC phase 1 (docs/GRPC.md): unary and server-streaming calls with
 * @grpc/grpc-js (Apache-2.0), schemas from .proto files via protobufjs
 * (BSD-3-Clause) or server reflection via grpc-js-reflection-client (MIT).
 * No protocol code is written here: grpc-js does HTTP/2 framing, protobufjs
 * does encoding. Everything shown passes through the redactor.
 *
 * No vscode import: unit-testable.
 */
import * as fs from 'node:fs';
import { rootCertificates } from 'node:tls';
import * as path from 'node:path';
import * as grpc from '@grpc/grpc-js';
import * as protobuf from 'protobufjs';
import { GrpcReflection } from 'grpc-js-reflection-client';
import { GrpcOptions } from '../model/schema';
import { Redactor, StreamDisplay } from '../security/redact';
import { MAX_SHOWN, StreamState, TimelineEvent } from '../stream/websocket';

export const MAX_GRPC_MESSAGE = 16 * 1024 * 1024;
const SENSITIVE_MD = /authorization|cookie|token|secret|password|api[-_]?key|session|auth/i;
const RESERVED_MD = /^(grpc-|:)|^(content-type|te|host|connection|transfer-encoding|upgrade)$/i;
const STATUS_NAMES: Record<number, string> = Object.fromEntries(Object.entries(grpc.status).filter(([, v]) => typeof v === 'number').map(([k, v]) => [v as number, k]));

export interface GrpcTarget {
  /** host:port for grpc-js. */
  address: string;
  tls: boolean;
}

export function parseGrpcUrl(url: string): { ok: true; value: GrpcTarget } | { ok: false; error: string } {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return { ok: false, error: 'Invalid URL. Use grpc://host:port (plaintext) or grpcs://host:port (TLS).' };
  }
  if (u.protocol !== 'grpc:' && u.protocol !== 'grpcs:') return { ok: false, error: `Unsupported URL scheme "${u.protocol}" for a gRPC request - use grpc:// or grpcs://.` };
  if (!u.hostname) return { ok: false, error: 'gRPC URL has no host.' };
  if ((u.pathname && u.pathname !== '/') || u.search || u.username || u.password) return { ok: false, error: 'gRPC URL must be just scheme://host:port (service and method are set separately).' };
  const tls = u.protocol === 'grpcs:';
  return { ok: true, value: { address: `${u.hostname}:${u.port || (tls ? '443' : '80')}`, tls } };
}

export function credentialsFor(t: GrpcTarget, verifyTls: boolean, client?: { cert?: Buffer; key?: Buffer; ca?: Buffer }): grpc.ChannelCredentials {
  if (!t.tls) return grpc.credentials.createInsecure();
  if (client && (client.cert || client.ca)) {
    // settings.clientCert.ca is ADDED to the system roots (same as HTTP), not a replacement.
    const roots = client.ca ? Buffer.concat([Buffer.from(rootCertificates.join('\n') + '\n'), client.ca]) : null;
    return verifyTls
      ? grpc.credentials.createSsl(roots, client.key ?? null, client.cert ?? null)
      : grpc.credentials.createSsl(roots, client.key ?? null, client.cert ?? null, { rejectUnauthorized: false, checkServerIdentity: () => undefined });
  }
  if (verifyTls) return grpc.credentials.createSsl();
  // settings.verifySsl = false: loudly warned by the caller.
  return grpc.credentials.createSsl(null, null, null, { rejectUnauthorized: false, checkServerIdentity: () => undefined });
}

export const CHANNEL_OPTIONS: grpc.ChannelOptions = {
  'grpc.max_receive_message_length': MAX_GRPC_MESSAGE,
  'grpc.max_send_message_length': MAX_GRPC_MESSAGE,
  'grpc.enable_retries': 0,
};

/** Metadata from request headers. Reserved names are skipped with a warning; -bin values are base64. */
/** Channel options, with request compression when asked (grpc-js: 1 = deflate, 2 = gzip). */
export function channelOptions(compression?: 'gzip' | 'deflate'): grpc.ChannelOptions {
  return compression ? { ...CHANNEL_OPTIONS, 'grpc.default_compression_algorithm': compression === 'gzip' ? 2 : 1 } : CHANNEL_OPTIONS;
}

const HEALTH_PROTO = `syntax = "proto3"; package grpc.health.v1;
message HealthCheckRequest { string service = 1; }
message HealthCheckResponse { enum ServingStatus { UNKNOWN = 0; SERVING = 1; NOT_SERVING = 2; SERVICE_UNKNOWN = 3; } ServingStatus status = 1; }`;

/**
 * Standard gRPC health check (grpc.health.v1.Health/Check). `service` '' asks
 * about the whole server. No proto files or reflection needed.
 */
export function healthCheck(t: GrpcTarget, creds: grpc.ChannelCredentials, md: grpc.Metadata, deadlineMs: number, service = ''): Promise<{ ok: true; status: string } | { ok: false; error: string; code?: number }> {
  const root = protobuf.parse(HEALTH_PROTO).root;
  const Req = root.lookupType('grpc.health.v1.HealthCheckRequest');
  const Res = root.lookupType('grpc.health.v1.HealthCheckResponse');
  const client = new grpc.Client(t.address, creds, CHANNEL_OPTIONS);
  return new Promise((ok) => {
    client.makeUnaryRequest('/grpc.health.v1.Health/Check', (o: Record<string, unknown>) => Buffer.from(Req.encode(Req.fromObject(o)).finish()),
      (b: Buffer) => Res.toObject(Res.decode(b), { enums: String, defaults: true }) as { status: string },
      { service }, md, { deadline: Date.now() + deadlineMs }, (err, res) => {
        client.close();
        if (err) ok({ ok: false, code: err.code, error: err.code === grpc.status.UNIMPLEMENTED ? 'the server does not implement grpc.health.v1.Health' : `${STATUS_NAMES[err.code] ?? err.code}: ${err.details}` });
        else ok({ ok: true, status: res?.status ?? 'UNKNOWN' });
      });
  });
}

export function buildMetadata(headers: [string, string][], warn: (m: string) => void): grpc.Metadata {
  const md = new grpc.Metadata();
  for (const [k0, v] of headers) {
    const k = k0.trim().toLowerCase();
    if (!k) continue;
    if (RESERVED_MD.test(k)) {
      warn(`metadata "${k}" is reserved by gRPC and was not sent`);
      continue;
    }
    if (!/^[0-9a-z_.-]+$/.test(k)) {
      warn(`metadata "${k}" is not a valid gRPC metadata key (lowercase letters, digits, _ . -) and was not sent`);
      continue;
    }
    if (k.endsWith('-bin')) md.add(k, Buffer.from(v, 'base64'));
    else md.add(k, v);
  }
  return md;
}

function realInside(root: string, p: string): string | undefined {
  try {
    const r = fs.realpathSync(p);
    const base = fs.realpathSync(root);
    const rel = path.relative(base, r);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? r : undefined;
  } catch {
    return undefined;
  }
}

/** Load .proto files (workspace-relative); imports resolve only inside the workspace. */
export function loadProtoFiles(workspaceRoot: string, g: GrpcOptions): { ok: true; root: protobuf.Root } | { ok: false; error: string } {
  const files: string[] = [];
  for (const f of g.protoFiles ?? []) {
    const p = realInside(workspaceRoot, path.resolve(workspaceRoot, f));
    if (!p) return { ok: false, error: `proto file "${f}" not found inside the workspace` };
    files.push(p);
  }
  const dirs = (g.importPaths ?? []).map((d) => realInside(workspaceRoot, path.resolve(workspaceRoot, d))).filter((d): d is string => !!d);
  const root = new protobuf.Root();
  root.resolvePath = (origin, target) => {
    if (path.isAbsolute(target)) return realInside(workspaceRoot, target) ?? (null as unknown as string);
    for (const base of [origin ? path.dirname(origin) : workspaceRoot, ...dirs, workspaceRoot]) {
      const hit = realInside(workspaceRoot, path.resolve(base, target));
      if (hit) return hit;
    }
    // google/protobuf/*.proto are bundled in protobufjs (checked before resolvePath). Anything else
    // not found inside the workspace is skipped: never fall back to the raw path, which would be
    // read relative to the extension host's cwd, outside the workspace (final audit).
    return null as unknown as string;
  };
  try {
    root.loadSync(files, { keepCase: false });
    root.resolveAll();
  } catch (e) {
    return { ok: false, error: `could not load proto files: ${(e as Error).message.split('\n')[0]}` };
  }
  return { ok: true, root };
}

/** Server reflection (v1, falling back to v1alpha). */
export async function reflect(t: GrpcTarget, creds: grpc.ChannelCredentials, md: grpc.Metadata, deadlineMs: number, symbol?: string): Promise<{ ok: true; root?: protobuf.Root; services: string[] } | { ok: false; error: string }> {
  let last = '';
  for (const version of ['v1', 'v1alpha']) {
    const client = new GrpcReflection(t.address, creds, CHANNEL_OPTIONS, version);
    try {
      const deadline = Date.now() + deadlineMs;
      const services = (await client.listServices('*', md, { deadline })).filter((x) => !/^grpc\.reflection\./.test(x));
      const root = symbol ? (await client.getDescriptorBySymbol(symbol, md, { deadline })).getProtobufJsRoot() : undefined;
      root?.resolveAll();
      return { ok: true, root, services };
    } catch (e) {
      // grpc-js errors carry .code; the reflection client rethrows them as Error("12 UNIMPLEMENTED: ...").
      const err = e as { code?: number; details?: string; message?: string };
      const mm = /(?:^|: )(\d+) ([A-Z_]+)/.exec(err.message ?? '');
      const code = err.code ?? (mm ? Number(mm[1]) : undefined);
      last = code !== undefined ? (STATUS_NAMES[code] ?? String(code)) : (err.message ?? String(e)).split('\n')[0];
      if (code !== grpc.status.UNIMPLEMENTED) break;
    } finally {
      (client as unknown as { client?: grpc.Client }).client?.close();
    }
  }
  return { ok: false, error: `server reflection failed (${last}); add .proto files instead` };
}

export interface MethodInfo {
  path: string;
  requestType: protobuf.Type;
  responseType: protobuf.Type;
  clientStreaming: boolean;
  serverStreaming: boolean;
}

export function findMethod(root: protobuf.Root, service: string, method: string): { ok: true; value: MethodInfo } | { ok: false; error: string } {
  let svc: protobuf.Service;
  try {
    svc = root.lookupService(service);
  } catch {
    return { ok: false, error: `service "${service}" not found` };
  }
  const m = svc.methods[method];
  if (!m) return { ok: false, error: `method "${method}" not found in ${service} (has: ${Object.keys(svc.methods).join(', ') || 'none'})` };
  m.resolve();
  return {
    ok: true,
    value: { path: `/${service}/${method}`, requestType: m.resolvedRequestType!, responseType: m.resolvedResponseType!, clientStreaming: !!m.requestStream, serverStreaming: !!m.responseStream },
  };
}

/** List "Service/Method (kind)" for every service in the root. */
export function listMethods(root: protobuf.Root): { service: string; method: string; kind: string }[] {
  const out: { service: string; method: string; kind: string }[] = [];
  const walk = (ns: protobuf.NamespaceBase) => {
    for (const o of ns.nestedArray) {
      if (o instanceof protobuf.Service) {
        for (const m of o.methodsArray) out.push({ service: o.fullName.replace(/^\./, ''), method: m.name, kind: m.requestStream ? (m.responseStream ? 'bidi streaming' : 'client streaming') : m.responseStream ? 'server streaming' : 'unary' });
      } else if (o instanceof protobuf.Namespace) walk(o);
    }
  };
  walk(root);
  return out;
}

/** Warnings for fields the message type does not have, and protobufjs verify errors. Does not block. */
export function validateMessage(type: protobuf.Type, value: unknown, at = ''): string[] {
  const out: string[] = [];
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [`${at || 'message'}: expected a JSON object for ${type.name}`];
  const byName = new Map<string, protobuf.Field>();
  for (const f of type.fieldsArray) {
    byName.set(f.name, f);
    const orig = (f.options?.json_name as string | undefined) ?? f.name.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase());
    byName.set(orig, f);
  }
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const f = byName.get(k) ?? byName.get(k.replace(/_([a-z])/g, (_m, c: string) => c.toUpperCase()));
    const where = at ? `${at}.${k}` : k;
    if (!f) {
      out.push(`${where}: no such field in ${type.name} (ignored)`);
      continue;
    }
    f.resolve();
    if (f.resolvedType instanceof protobuf.Enum && v !== null) {
      const en = f.resolvedType;
      for (const x of f.repeated && Array.isArray(v) ? v : [v]) {
        const ok = typeof x === 'string' ? Object.prototype.hasOwnProperty.call(en.values, x) : typeof x === 'number' && Object.prototype.hasOwnProperty.call(en.valuesById, x);
        if (!ok) out.push(`${where}: ${JSON.stringify(x)} is not a ${en.name} value (${Object.keys(en.values).join(', ')})`);
      }
    }
    if (f.resolvedType instanceof protobuf.Type && v !== null && !(f.resolvedType.fullName.startsWith('.google.protobuf.'))) {
      if (f.repeated && Array.isArray(v)) v.forEach((x, i) => out.push(...validateMessage(f.resolvedType as protobuf.Type, x, `${where}[${i}]`)));
      else if (!f.repeated && !f.map) out.push(...validateMessage(f.resolvedType, v, where));
    }
  }
  if (!at) {
    try {
      const err = type.verify(type.toObject(type.fromObject(value as Record<string, unknown>)));
      if (err) out.push(`message: ${err}`);
    } catch (e) {
      out.push(`message: ${(e as Error).message}`);
    }
  }
  return out;
}

export interface GrpcHandlers {
  onEvent: (e: TimelineEvent) => void;
  onState: (s: StreamState, info?: { protocol?: string }) => void;
}

function show(text: string, mask: ((s: string) => string) | null): { text: string; truncated?: boolean } {
  const r = mask ? mask(text) : text;
  return r.length > MAX_SHOWN ? { text: r.slice(0, MAX_SHOWN), truncated: true } : { text: r };
}

/** Response metadata text; `red` null = as received (the user's own panel). */
function mdText(md: grpc.Metadata, red: Redactor | null): string {
  const lines: string[] = [];
  for (const [k, vs] of Object.entries(md.getMap())) {
    const v = Buffer.isBuffer(vs) ? `(binary ${vs.length} bytes)` : String(vs);
    lines.push(`${k}: ${!red ? v : SENSITIVE_MD.test(k) ? '<masked>' : red.redact(v)}`);
  }
  return lines.join('\n');
}

/** One call at a time; mirrors WsSession's state model for the shared timeline UI. */
export class GrpcSession {
  private call?: grpc.ClientUnaryCall | grpc.ClientReadableStream<unknown> | grpc.ClientWritableStream<unknown> | grpc.ClientDuplexStream<unknown, unknown>;
  /** Client / bidi streaming: the open request stream and its encoder. */
  private writer?: { stream: grpc.ClientWritableStream<unknown>; method: MethodInfo; ended: boolean; sent: number };
  private client?: grpc.Client;
  private state: StreamState = 'closed';

  constructor(private red: Redactor, private h: GrpcHandlers, private readonly display: StreamDisplay = {}) {}

  /** Redactor for incoming messages and metadata: none in the user's panel (display.unmaskIncoming). */
  private get inRed(): Redactor | null {
    return this.display.unmaskIncoming ? null : this.red;
  }

  private set(s: StreamState): void {
    this.state = s;
    this.h.onState(s, s === 'open' ? { protocol: 'gRPC' } : undefined);
  }

  private ev(e: Omit<TimelineEvent, 'at'>): void {
    this.h.onEvent({ at: Date.now(), ...e });
  }

  /** Start a call. `message` is the parsed JSON request; `mask` replaces the redactor for the sent message in the timeline. */
  start(t: GrpcTarget, creds: grpc.ChannelCredentials, m: MethodInfo, message: Record<string, unknown>, md: grpc.Metadata, deadlineMs: number, compression?: 'gzip' | 'deflate', mask?: (s: string) => string): void {
    const serialize = (o: Record<string, unknown>) => Buffer.from(m.requestType.encode(m.requestType.fromObject(o)).finish());
    const deserialize = (b: Buffer) => m.responseType.toObject(m.responseType.decode(b), { longs: String, enums: String, bytes: String, defaults: true, json: true });
    let size: number;
    try {
      size = serialize(message).length;
    } catch (e) {
      this.ev({ kind: 'error', text: this.red.redact(`message does not fit ${m.requestType.name}: ${(e as Error).message}. Nothing was sent.`) });
      return;
    }
    this.dispose();
    this.client = new grpc.Client(t.address, creds, channelOptions(compression));
    const body = JSON.stringify(message, null, 2);
    if (compression) this.ev({ kind: 'info', text: `request messages are ${compression}-compressed (grpc-encoding: ${compression})` });
    this.set('connecting');
    const kind = m.clientStreaming ? (m.serverStreaming ? 'bidi-streaming' : 'client-streaming') : m.serverStreaming ? 'server-streaming' : 'unary';
    this.ev({ kind: 'open', text: `${kind} call ${m.path} on ${t.tls ? 'grpcs' : 'grpc'}://${t.address}${m.clientStreaming ? ' (the first message is sent now; send more with Send, then End stream)' : ''}` });
    this.ev({ kind: 'sent', dir: 'out', size, ...show(body, mask ?? this.red.redact) });
    const deadline = Date.now() + deadlineMs;
    let received = 0;
    const onStatus = (st: grpc.StatusObject) => {
      const name = STATUS_NAMES[st.code] ?? String(st.code);
      const trailers = mdText(st.metadata, this.inRed);
      this.ev({ kind: st.code === grpc.status.OK ? 'close' : 'error', code: st.code, text: `status ${name} (${st.code})${st.details && st.code !== grpc.status.OK ? `: ${this.red.redact(st.details)}` : ''}${m.clientStreaming ? `, ${this.writer?.sent ?? 0} sent` : ''}${m.serverStreaming ? `, ${received} message(s)` : ''}` });
      this.writer = undefined;
      if (trailers) this.ev({ kind: 'info', text: `trailers\n${trailers}` });
      this.set('closed');
      this.client?.close();
    };
    const onData = (msg: unknown) => {
      received++;
      if (this.state === 'connecting') this.set('open');
      const text = JSON.stringify(msg, null, 2);
      this.ev({ kind: 'received', dir: 'in', size: Buffer.byteLength(text), ...show(text, this.inRed ? this.inRed.redact : null) });
    };
    const onMeta = (h: grpc.Metadata) => {
      if (this.state === 'connecting') this.set('open');
      const t2 = mdText(h, this.inRed);
      if (t2) this.ev({ kind: 'info', text: `response headers\n${t2}` });
    };
    if (m.clientStreaming) {
      const call = m.serverStreaming
        ? this.client.makeBidiStreamRequest(m.path, serialize, deserialize, md, { deadline })
        : this.client.makeClientStreamRequest(m.path, serialize, deserialize, md, { deadline }, (err, res) => { if (!err && res !== undefined) onData(res); });
      call.on('metadata', onMeta);
      if (m.serverStreaming) call.on('data', onData);
      call.on('status', onStatus);
      call.on('error', () => undefined);
      this.call = call;
      this.writer = { stream: call as grpc.ClientWritableStream<unknown>, method: m, ended: false, sent: 0 };
      // Client streams have no response headers until the server answers: open now so Send / End stream work.
      this.set('open');
      this.writer.stream.write(message);
      this.writer.sent++;
    } else if (m.serverStreaming) {
      const call = this.client.makeServerStreamRequest(m.path, serialize, deserialize, message, md, { deadline });
      call.on('metadata', onMeta);
      call.on('data', onData);
      call.on('status', onStatus);
      call.on('error', () => undefined); // status carries the details
      this.call = call;
    } else {
      const call = this.client.makeUnaryRequest(m.path, serialize, deserialize, message, md, { deadline }, (err, res) => {
        if (!err && res !== undefined) onData(res);
      });
      call.on('metadata', onMeta);
      call.on('status', onStatus);
      this.call = call;
    }
  }

  /** Client / bidi streaming: is a request stream open for more messages? */
  get canWrite(): boolean {
    return !!this.writer && !this.writer.ended && this.state === 'open';
  }

  /** Send one more message on an open client / bidi stream. Returns an error text or undefined. `mask` replaces the redactor for the sent message. */
  write(message: Record<string, unknown>, mask?: (s: string) => string): string | undefined {
    const w = this.writer;
    if (!w || w.ended || this.state !== 'open') return 'No open client stream. Invoke a client- or bidi-streaming method first.';
    let size: number;
    try { size = w.method.requestType.encode(w.method.requestType.fromObject(message)).finish().length; } catch (e) { return this.red.redact(`message does not fit ${w.method.requestType.name}: ${(e as Error).message}. Not sent.`); }
    w.stream.write(message);
    w.sent++;
    this.ev({ kind: 'sent', dir: 'out', size, ...show(JSON.stringify(message, null, 2), mask ?? this.red.redact) });
    return undefined;
  }

  /** Half-close the request stream (the server then answers / finishes). */
  end(): string | undefined {
    const w = this.writer;
    if (!w || w.ended) return 'No open client stream.';
    w.ended = true;
    w.stream.end();
    this.ev({ kind: 'info', text: `request stream ended after ${w.sent} message(s); waiting for the server` });
    return undefined;
  }

  cancel(): void {
    if (this.call && this.state !== 'closed') {
      this.set('closing');
      this.call.cancel();
    }
  }

  dispose(): void {
    this.call?.cancel();
    this.call = undefined;
    this.client?.close();
    this.client = undefined;
  }
}
