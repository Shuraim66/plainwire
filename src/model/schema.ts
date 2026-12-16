/**
 * Request file format, version 1.
 *
 * One request per JSON file anywhere under the requests folder (default `plainwire/`). Folders are
 * collections. Files are pretty-printed with 2-space indent and a trailing
 * newline, keys in a stable order, so diffs stay small and readable.
 */

import { parsePreRun, serializePreRun, type PreRun } from '../prerun/prerun';

export const FORMAT_VERSION = 1;

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface KeyValue {
  name: string;
  value: string;
  /** Defaults to true when omitted. */
  enabled?: boolean;
}

export type BodyType = 'none' | 'json' | 'text' | 'xml' | 'form-urlencoded' | 'form-data' | 'graphql' | 'binary';

/**
 * A form-data field. Text fields are plain KeyValues. File fields have
 * type "file" and `value` holds the file path: relative paths resolve
 * against the workspace folder root (the folder holding .env); {{vars}} are
 * substituted. The file is read at send time and its contents are never
 * stored, logged or shown.
 */
export interface FormField extends KeyValue {
  type?: 'file';
  /** Part Content-Type; default guessed from the file extension. */
  contentType?: string;
  /** File name sent in Content-Disposition; default the path's base name. */
  fileName?: string;
  /** Note shown in the editor's form-data table; never sent. */
  description?: string;
}

export interface RequestBody {
  type: BodyType;
  /** Raw content for json/text/xml/graphql (graphql: the query). */
  content?: string;
  /** GraphQL variables as a JSON string. */
  variables?: string;
  /** graphql: schema file (SDL or introspection JSON) chosen with "Schema file...", workspace-relative; reloaded when the request opens. */
  schemaFile?: string;
  /** Fields for form-urlencoded / form-data (file fields only in form-data). */
  form?: FormField[];
  /** binary: path of the file sent as the whole body (same resolution as file fields). */
  file?: string;
}

export type RequestAuth =
  | { type: 'none' }
  | { type: 'basic'; username: string; password: string }
  | { type: 'bearer'; token: string; prefix?: string }
  | AwsV4Auth
  | { type: 'digest'; username: string; password: string }
  /** NTLMv2 (Windows / IIS). username may be DOMAIN\\user when domain is empty. */
  | { type: 'ntlm'; username: string; password: string; domain?: string; workstation?: string }
  | OAuth2Auth
  /** Use the nearest folder's auth (_folder.json, src/model/folderSettings.ts). Resolved before sending. */
  | { type: 'inherit' };

/** AWS Signature Version 4 (docs/AUTH_SIGV4_DIGEST_MTLS.md). Keys belong in .env as {{vars}}. */
export interface AwsV4Auth {
  type: 'awsv4';
  accessKeyId: string;
  secretAccessKey: string;
  /** Temporary credentials (STS). Sent as X-Amz-Security-Token. */
  sessionToken?: string;
  region: string;
  service: string;
}

/**
 * Client certificate for mutual TLS (settings.clientCert). Paths resolve like
 * file uploads (relative to the workspace root; outside needs confirmation).
 * Either cert + key (PEM) or pfx (PKCS#12). passphrase usually {{var}}.
 */
/** Why a clientCert cannot be used (checked on send, not on parse, so half-typed settings still load), or undefined. */
export function clientCertProblem(c: ClientCert): string | undefined {
  if (c.pfx && (c.cert || c.key)) return 'use either pfx or cert + key, not both';
  if (!c.pfx && !!c.cert !== !!c.key) return 'cert and key must both be set';
  if (!c.pfx && !c.cert && !c.ca) return 'no certificate file set';
  return undefined;
}

export interface ClientCert {
  cert?: string;
  key?: string;
  pfx?: string;
  passphrase?: string;
  /** Extra CA certificate (PEM) trusted for this request, added to the system roots. */
  ca?: string;
}

/** OAuth2 client credentials (docs/SCHEMA_PRELAUNCH.md) or authorization code + PKCE (docs/OAUTH2_AUTHCODE.md). */
export interface OAuth2Auth {
  type: 'oauth2';
  grant: 'client_credentials' | 'authorization_code';
  /** authorization_code: the authorization endpoint opened in the browser. */
  authUrl?: string;
  /** authorization_code: loopback redirect (http://127.0.0.1:<port>/<path>). Default: random port, /callback. */
  redirectUri?: string;
  /** authorization_code: PKCE S256. Default true; only `false` is written. */
  pkce?: boolean;
  tokenUrl: string;
  clientId: string;
  clientSecret: string;
  scope?: string;
  audience?: string;
  /** How client credentials are sent to the token endpoint. Default basic. */
  clientAuth: 'basic' | 'body';
  extraParams?: KeyValue[];
}

export type AssertionSource = 'json' | 'header' | 'body';
export const ASSERTION_OPS: Record<AssertionSource, readonly string[]> = {
  json: ['equals', 'notEquals', 'contains', 'exists', 'notExists', 'type'],
  header: ['equals', 'contains', 'exists', 'notExists'],
  body: ['contains', 'notContains'],
};
export const JSON_TYPES = ['string', 'number', 'boolean', 'null', 'object', 'array'] as const;

export interface Assertion {
  source: AssertionSource;
  /** json source: restricted JSONPath, e.g. $.data[0].id */
  path?: string;
  /** header source: header name (case-insensitive). */
  name?: string;
  op: string;
  /** Any JSON value; strings may contain {{vars}}. Absent for exists/notExists. */
  value?: unknown;
}

export interface RequestExpect {
  /** Expected HTTP status. When omitted, the runner treats any 2xx as pass. */
  status?: number;
  /** Maximum response time in ms. */
  maxTimeMs?: number;
  assertions?: Assertion[];
}

const PATH_RE = /^\$(?:\.[A-Za-z_$][A-Za-z0-9_$-]*|\[\d+\]|\["(?:[^"\\]|\\.)*"\])*$/;

/** Parse a restricted JSONPath into segments, or null when invalid. */
export function parseJsonPath(path: string): (string | number)[] | null {
  if (!PATH_RE.test(path)) return null;
  const segs: (string | number)[] = [];
  const re = /\.([A-Za-z_$][A-Za-z0-9_$-]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(path.slice(1)))) {
    if (m[1] !== undefined) segs.push(m[1]);
    else if (m[2] !== undefined) segs.push(Number(m[2]));
    else {
      try {
        segs.push(JSON.parse(m[3]) as string);
      } catch {
        return null;
      }
    }
  }
  return segs;
}

function parseAssertion(v: unknown, i: number): Assertion {
  const n = `assertion ${i + 1}`;
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new FormatError(`${n}: must be an object`);
  const o = v as Record<string, unknown>;
  const source = o.source as AssertionSource;
  if (typeof source !== 'string' || !(source in ASSERTION_OPS)) throw new FormatError(`${n}: unknown assertion source "${String(o.source)}"`);
  const op = o.op;
  if (typeof op !== 'string' || !ASSERTION_OPS[source].includes(op)) {
    throw new FormatError(`${n}: unknown assertion op "${String(op)}" for source "${source}"`);
  }
  const a: Assertion = { source, op };
  if (source === 'json') {
    if (typeof o.path !== 'string' || !o.path) throw new FormatError(`${n}: "path" is required`);
    if (!parseJsonPath(o.path)) throw new FormatError(`${n}: invalid json path "${o.path}"`);
    a.path = o.path;
  } else if (source === 'header') {
    if (typeof o.name !== 'string' || !o.name) throw new FormatError(`${n}: "name" is required`);
    a.name = o.name;
  }
  if (op !== 'exists' && op !== 'notExists') {
    if (!('value' in o) || o.value === undefined) throw new FormatError(`${n}: "value" is required for op "${op}"`);
    if (source !== 'json' && typeof o.value !== 'string') throw new FormatError(`${n}: "value" must be a string`);
    if (op === 'type' && !(JSON_TYPES as readonly unknown[]).includes(o.value)) throw new FormatError(`${n}: invalid type "${String(o.value)}"`);
    a.value = o.value;
  }
  return a;
}

/** Parse the "expect" object. Throws FormatError. */
export function parseExpect(v: unknown): RequestExpect | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new FormatError('"expect" must be an object');
  const o = v as Record<string, unknown>;
  const e: RequestExpect = {};
  if (typeof o.status === 'number') e.status = o.status;
  if (o.maxTimeMs !== undefined) {
    if (typeof o.maxTimeMs !== 'number' || !Number.isInteger(o.maxTimeMs) || o.maxTimeMs <= 0) {
      throw new FormatError('"expect.maxTimeMs" must be a positive integer');
    }
    e.maxTimeMs = o.maxTimeMs;
  }
  if (o.assertions !== undefined) {
    if (!Array.isArray(o.assertions)) throw new FormatError('"expect.assertions" must be an array');
    if (o.assertions.length) e.assertions = o.assertions.map(parseAssertion);
  }
  return e.status === undefined && e.maxTimeMs === undefined && !e.assertions ? undefined : e;
}

function serializeExpect(e: RequestExpect | undefined): Record<string, unknown> | undefined {
  if (!e) return undefined;
  const out: Record<string, unknown> = {};
  if (e.status !== undefined) out.status = e.status;
  if (e.maxTimeMs !== undefined) out.maxTimeMs = e.maxTimeMs;
  if (e.assertions?.length) {
    out.assertions = e.assertions.map((a) => {
      const x: Record<string, unknown> = { source: a.source };
      if (a.source === 'json') x.path = a.path;
      if (a.source === 'header') x.name = a.name;
      x.op = a.op;
      if (a.op !== 'exists' && a.op !== 'notExists') x.value = a.value;
      return x;
    });
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Variable capture (additive, optional): after a response is received, store
 * a value from it in a variable that later requests can use as {{var}}.
 * Captured values live in memory only (extension: per environment for the
 * VS Code session; CLI: per run) and take precedence over file variables.
 * See docs/CAPTURE.md.
 */
export type CaptureSource = 'json' | 'header' | 'status';
export const CAPTURE_SOURCES: readonly CaptureSource[] = ['json', 'header', 'status'];
export interface Capture {
  var: string;
  source: CaptureSource;
  /** json: restricted JSONPath like $.data[0].id */
  path?: string;
  /** header: header name (case-insensitive) */
  name?: string;
  /** Mask the value everywhere. Names that look secret are masked anyway. */
  secret?: boolean;
}
export const MAX_CAPTURES = 50;
export const CAPTURE_VAR_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,99}$/;
const UNSAFE_VAR_NAMES = new Set(['__proto__', 'constructor', 'prototype']);

export interface RequestScripts {
  /** Runs before the request is built; may set variables. An error stops the send. */
  pre?: string;
  /** Runs after the response; pw.test results become checks. An error is a failed check. */
  post?: string;
}

/** Parse "scripts". Throws FormatError. Undefined when absent or both empty. */
export function parseScripts(v: unknown): RequestScripts | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new FormatError('"scripts" must be an object with "pre" and/or "post"');
  const o = v as Record<string, unknown>;
  const out: RequestScripts = {};
  for (const k of ['pre', 'post'] as const) {
    const x = o[k];
    if (x === undefined || x === null || x === '') continue;
    if (typeof x !== 'string') throw new FormatError(`"scripts.${k}" must be a string`);
    if (x.length > 100_000) throw new FormatError(`"scripts.${k}" is longer than 100000 characters`);
    out[k] = x;
  }
  return out.pre || out.post ? out : undefined;
}

/** Parse "capture". Throws FormatError. Undefined when absent or empty. */
export function parseCaptures(v: unknown): Capture[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v)) throw new FormatError('"capture" must be an array');
  if (v.length > MAX_CAPTURES) throw new FormatError(`"capture" has more than ${MAX_CAPTURES} entries`);
  const out = v.map((x, i): Capture => {
    const n = `capture[${i}]`;
    if (!x || typeof x !== 'object' || Array.isArray(x)) throw new FormatError(`${n} must be an object`);
    const o = x as Record<string, unknown>;
    if (typeof o.var !== 'string' || !CAPTURE_VAR_RE.test(o.var) || UNSAFE_VAR_NAMES.has(o.var)) {
      throw new FormatError(`${n}: "var" must be a variable name (letters, digits, _ . -; starting with a letter or _)`);
    }
    if (typeof o.source !== 'string' || !(CAPTURE_SOURCES as readonly string[]).includes(o.source)) {
      throw new FormatError(`${n}: "source" must be json, header or status`);
    }
    const c: Capture = { var: o.var, source: o.source as CaptureSource };
    if (c.source === 'json') {
      if (typeof o.path !== 'string' || !parseJsonPath(o.path)) throw new FormatError(`${n}: "path" must be a JSONPath like $.data[0].id`);
      c.path = o.path;
    }
    if (c.source === 'header') {
      if (typeof o.name !== 'string' || !o.name.trim()) throw new FormatError(`${n}: "name" (header name) is required`);
      c.name = o.name;
    }
    if (o.secret !== undefined && typeof o.secret !== 'boolean') throw new FormatError(`${n}: "secret" must be true or false`);
    if (o.secret === true) c.secret = true;
    return c;
  });
  return out.length ? out : undefined;
}

function serializeCaptures(c: Capture[] | undefined): Record<string, unknown>[] | undefined {
  if (!c?.length) return undefined;
  return c.map((x) => {
    const o: Record<string, unknown> = { var: x.var, source: x.source };
    if (x.source === 'json') o.path = x.path;
    if (x.source === 'header') o.name = x.name;
    if (x.secret) o.secret = true;
    return o;
  });
}

/**
 * Per-request network settings (additive, all optional). Only non-default
 * values are written: verifySsl and followRedirects default to true,
 * maxRedirects to 10, timeoutMs to the plainwire.timeoutMs setting (CLI: --timeout).
 */
export interface RequestSettings {
  /** false turns TLS certificate verification off for this request only. Loud warning in editor and runner. */
  verifySsl?: boolean;
  followRedirects?: boolean;
  /** 0..50. */
  maxRedirects?: number;
  /** 1..3600000 ms. */
  timeoutMs?: number;
  clientCert?: ClientCert;
}

/** Mock server response for a request file (additive, optional). */
export interface MockResponse {
  /** 100..599, default 200. */
  status: number;
  headers?: KeyValue[];
  body?: string;
  /** 0..10000 ms. */
  delayMs?: number;
}
export const MAX_MOCK_DELAY_MS = 10000;

/**
 * Where an imported request came from, so OpenAPI sync can update it without
 * clobbering edits (docs/OPENAPI_SYNC.md). `base` holds a short hash per synced
 * field of the content as last imported or synced.
 */
export interface RequestOrigin {
  source: 'openapi';
  /** "METHOD /path/{template}" as in the spec. */
  op: string;
  operationId?: string;
  base?: Record<string, string>;
}

export function parseOrigin(v: unknown): RequestOrigin | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new FormatError('"origin" must be an object');
  const o = v as Record<string, unknown>;
  if (o.source !== 'openapi') throw new FormatError('"origin.source" must be "openapi"');
  if (typeof o.op !== 'string' || !o.op) throw new FormatError('"origin.op" must be a non-empty string');
  const r: RequestOrigin = { source: 'openapi', op: o.op };
  if (o.operationId !== undefined) {
    if (typeof o.operationId !== 'string') throw new FormatError('"origin.operationId" must be a string');
    if (o.operationId) r.operationId = o.operationId;
  }
  if (o.base !== undefined) {
    if (!o.base || typeof o.base !== 'object' || Array.isArray(o.base)) throw new FormatError('"origin.base" must be an object');
    const b: Record<string, string> = {};
    for (const [k, h] of Object.entries(o.base as Record<string, unknown>)) {
      if (typeof h !== 'string') throw new FormatError(`"origin.base.${k}" must be a string`);
      b[k] = h;
    }
    r.base = b;
  }
  return r;
}

export function parseMock(v: unknown): MockResponse | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new FormatError('"mock" must be an object');
  const o = v as Record<string, unknown>;
  const status = o.status === undefined ? 200 : o.status;
  if (typeof status !== 'number' || !Number.isInteger(status) || status < 100 || status > 599) throw new FormatError('"mock.status" must be an integer from 100 to 599');
  const m: MockResponse = { status };
  const headers = kvList(o.headers, 'mock.headers');
  if (headers.length) m.headers = headers;
  if (o.body !== undefined && o.body !== null) {
    if (typeof o.body !== 'string') throw new FormatError('"mock.body" must be a string');
    if (o.body) m.body = o.body;
  }
  if (o.delayMs !== undefined && o.delayMs !== null) {
    const d = o.delayMs;
    if (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > MAX_MOCK_DELAY_MS) throw new FormatError(`"mock.delayMs" must be an integer from 0 to ${MAX_MOCK_DELAY_MS}`);
    if (d) m.delayMs = d;
  }
  return m;
}

export const MAX_REDIRECTS_LIMIT = 50;
export const MAX_TIMEOUT_MS = 3_600_000;

/** Parse "settings". Throws FormatError. Returns undefined when everything is default. */
export function parseSettings(v: unknown): RequestSettings | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'object' || Array.isArray(v)) throw new FormatError('"settings" must be an object');
  const o = v as Record<string, unknown>;
  const s: RequestSettings = {};
  for (const k of ['verifySsl', 'followRedirects'] as const) {
    if (o[k] === undefined) continue;
    if (typeof o[k] !== 'boolean') throw new FormatError(`"settings.${k}" must be true or false`);
    if (o[k] === false) s[k] = false;
  }
  if (o.maxRedirects !== undefined) {
    const n = o.maxRedirects;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 0 || n > MAX_REDIRECTS_LIMIT) throw new FormatError(`"settings.maxRedirects" must be an integer from 0 to ${MAX_REDIRECTS_LIMIT}`);
    if (n !== 10) s.maxRedirects = n;
  }
  if (o.timeoutMs !== undefined) {
    const n = o.timeoutMs;
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_TIMEOUT_MS) throw new FormatError(`"settings.timeoutMs" must be an integer from 1 to ${MAX_TIMEOUT_MS}`);
    s.timeoutMs = n;
  }
  if (o.clientCert !== undefined && o.clientCert !== null) {
    const c = o.clientCert;
    if (typeof c !== 'object' || Array.isArray(c)) throw new FormatError('"settings.clientCert" must be an object');
    const co = c as Record<string, unknown>;
    const cc: ClientCert = {};
    for (const k of ['cert', 'key', 'pfx', 'passphrase', 'ca'] as const) {
      if (co[k] === undefined || co[k] === null || co[k] === '') continue;
      if (typeof co[k] !== 'string') throw new FormatError(`"settings.clientCert.${k}" must be a string`);
      cc[k] = co[k] as string;
    }
    if (Object.keys(cc).length) s.clientCert = cc;
  }
  return Object.keys(s).length ? s : undefined;
}

function serializeSettings(s: RequestSettings | undefined): Record<string, unknown> | undefined {
  if (!s) return undefined;
  const out: Record<string, unknown> = {};
  if (s.verifySsl === false) out.verifySsl = false;
  if (s.followRedirects === false) out.followRedirects = false;
  if (s.maxRedirects !== undefined && s.maxRedirects !== 10) out.maxRedirects = s.maxRedirects;
  if (s.timeoutMs !== undefined) out.timeoutMs = s.timeoutMs;
  if (s.clientCert) {
    const c: Record<string, unknown> = {};
    for (const k of ['cert', 'key', 'pfx', 'passphrase', 'ca'] as const) if (s.clientCert[k]) c[k] = s.clientCert[k];
    if (Object.keys(c).length) out.clientCert = c;
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Connection protocol (additive, optional; omitted = "http").
 * - websocket: ws:// or wss:// URL; method is ignored (always GET upgrade);
 *   body (none/text/json) is the message draft; websocket.subprotocols.
 * - sse: GET text/event-stream; body is always none.
 * The CLI runner skips both with a clear SKIPPED reason (post-launch).
 */
export type Protocol = 'http' | 'websocket' | 'sse' | 'grpc' | 'socketio';
export const PROTOCOLS: readonly Protocol[] = ['http', 'websocket', 'sse', 'grpc', 'socketio'];

/**
 * Socket.IO (protocol "socketio"): url http(s):// or ws(s)://host[:port][/namespace].
 * Uses the WebSocket transport only. body (none/text/json) is the emit draft.
 */
export interface SocketIoOptions {
  /** Engine.IO path on the server, default /socket.io. */
  path?: string;
  /** Event name used by Emit, default "message". */
  event?: string;
}
const SIO_PATH_RE = /^\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*$/;
const SIO_EVENT_RE = /^[^\0\r\n]{1,200}$/;
/** Names reserved by the Socket.IO client; emitting them throws. */
export const SIO_RESERVED_EVENTS = ['connect', 'connect_error', 'disconnect', 'disconnecting', 'newListener', 'removeListener'];

/**
 * gRPC (protocol "grpc"): url grpc://host:port (plaintext) or grpcs://host:port (TLS).
 * The message is body type json (or none = empty message); headers are metadata.
 * Schema from protoFiles (workspace-relative) or, when there are none, server reflection.
 */
export interface GrpcOptions {
  /** Fully-qualified service, e.g. helloworld.Greeter. */
  service: string;
  method: string;
  protoFiles?: string[];
  importPaths?: string[];
  /** Compress request messages (grpc-encoding). Default: none. */
  compression?: 'gzip' | 'deflate';
}
const GRPC_NAME_RE = /^[A-Za-z_][A-Za-z0-9_.]*$/;
const GRPC_PATH_RE = /^(?![\\/])(?![A-Za-z]:)(?!.*(^|[\\/])\.\.([\\/]|$))[^\0\r\n]+$/;
const WS_BODY_TYPES: BodyType[] = ['none', 'text', 'json'];

export interface WebSocketOptions {
  /** Sec-WebSocket-Protocol values offered, in order. */
  subprotocols?: string[];
}

/** Subprotocol tokens (RFC 6455: an HTTP token). */
const TOKEN_RE = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

export interface ApiRequest {
  kind: 'request';
  version: number;
  /** Omitted (undefined) means http. */
  protocol?: Protocol;
  websocket?: WebSocketOptions;
  grpc?: GrpcOptions;
  socketio?: SocketIoOptions;
  name: string;
  method: HttpMethod;
  url: string;
  /** Optional sort order inside its folder (lower first). Ties sort by name. */
  seq?: number;
  params: KeyValue[];
  /**
   * Values for {{name}} placeholders in the URL path, per request (docs/VARIABLES.md).
   * A non-empty value wins over environments for that name in the URL only;
   * an empty value falls back to the environment / .env.
   */
  pathParams?: KeyValue[];
  headers: KeyValue[];
  body: RequestBody;
  auth: RequestAuth;
  expect?: RequestExpect;
  capture?: Capture[];
  /** Pre/post-request JavaScript (docs/SCRIPTING.md). Run in a vm sandbox; trusted collections only. */
  scripts?: RequestScripts;
  /** Requests run before this one, under conditions; optional cookie clearing (src/prerun/prerun.ts). */
  preRun?: PreRun;
  settings?: RequestSettings;
  /** Response served by the mock server for this request (docs/MOCK.md). */
  mock?: MockResponse;
  /** Import origin for OpenAPI sync (docs/OPENAPI_SYNC.md). */
  origin?: RequestOrigin;
  /** Free-form notes. */
  docs?: string;
}

export class FormatError extends Error {}

export function newRequest(name: string, method: HttpMethod = 'GET', url = ''): ApiRequest {
  return {
    kind: 'request',
    version: FORMAT_VERSION,
    name,
    method,
    url,
    params: [],
    headers: [],
    body: { type: 'none' },
    auth: { type: 'none' },
  };
}

function str(v: unknown, def = ''): string {
  if (v === undefined || v === null) return def;
  return typeof v === 'string' ? v : String(v);
}

function kvList(v: unknown, field: string): KeyValue[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw new FormatError(`"${field}" must be an array`);
  return v.map((item, i) => {
    if (typeof item !== 'object' || item === null) throw new FormatError(`"${field}[${i}]" must be an object`);
    const o = item as Record<string, unknown>;
    const kv: KeyValue = { name: str(o.name), value: str(o.value) };
    if (o.enabled === false) kv.enabled = false;
    return kv;
  });
}

const BODY_TYPES: BodyType[] = ['none', 'json', 'text', 'xml', 'form-urlencoded', 'form-data', 'graphql', 'binary'];

function formList(v: unknown, multipart: boolean): FormField[] {
  const list = kvList(v, 'body.form');
  if (!Array.isArray(v)) return list;
  return list.map((kv, i) => {
    const o = v[i] as Record<string, unknown>;
    const withDesc = <T extends FormField>(f: T): T => {
      if (multipart && typeof o.description === 'string' && o.description) f.description = o.description;
      return f;
    };
    if (o.type === undefined || o.type === 'text') return withDesc({ ...kv });
    if (o.type !== 'file') throw new FormatError(`"body.form[${i}].type" must be "text" or "file"`);
    if (!multipart) throw new FormatError(`"body.form[${i}]": file fields are only allowed in form-data bodies`);
    const f: FormField = { ...kv, type: 'file' };
    if (typeof o.contentType === 'string' && o.contentType) f.contentType = o.contentType;
    if (typeof o.fileName === 'string' && o.fileName) f.fileName = o.fileName;
    return withDesc(f);
  });
}

function parseBody(v: unknown): RequestBody {
  if (v === undefined || v === null) return { type: 'none' };
  if (typeof v !== 'object') throw new FormatError('"body" must be an object');
  const o = v as Record<string, unknown>;
  const type = str(o.type, 'none') as BodyType;
  if (!BODY_TYPES.includes(type)) throw new FormatError(`unknown body type "${type}"`);
  const body: RequestBody = { type };
  if (o.content !== undefined) body.content = str(o.content);
  if (o.variables !== undefined) body.variables = str(o.variables);
  if (o.schemaFile !== undefined && type === 'graphql') body.schemaFile = str(o.schemaFile);
  if (o.form !== undefined) body.form = formList(o.form, type === 'form-data');
  if (o.file !== undefined) body.file = str(o.file);
  return body;
}

export function parseAuth(v: unknown): RequestAuth {
  if (v === undefined || v === null) return { type: 'none' };
  if (typeof v !== 'object') throw new FormatError('"auth" must be an object');
  const o = v as Record<string, unknown>;
  switch (o.type) {
    case undefined:
    case 'none':
      return { type: 'none' };
    case 'inherit':
      return { type: 'inherit' };
    case 'basic':
      return { type: 'basic', username: str(o.username), password: str(o.password) };
    case 'bearer': {
      const a: RequestAuth = { type: 'bearer', token: str(o.token) };
      if (o.prefix !== undefined) a.prefix = str(o.prefix);
      return a;
    }
    case 'awsv4': {
      const a: AwsV4Auth = { type: 'awsv4', accessKeyId: str(o.accessKeyId), secretAccessKey: str(o.secretAccessKey), region: str(o.region), service: str(o.service) };
      if (o.sessionToken) a.sessionToken = str(o.sessionToken);
      return a;
    }
    case 'digest':
      return { type: 'digest', username: str(o.username), password: str(o.password) };
    case 'ntlm': {
      const a: RequestAuth = { type: 'ntlm', username: str(o.username), password: str(o.password) };
      if (o.domain) a.domain = str(o.domain);
      if (o.workstation) a.workstation = str(o.workstation);
      return a;
    }
    case 'oauth2': {
      const grant = str(o.grant, 'client_credentials');
      if (grant !== 'client_credentials' && grant !== 'authorization_code') throw new FormatError(`unsupported oauth2 grant "${grant}"`);
      const clientAuth = str(o.clientAuth, 'basic');
      if (clientAuth !== 'basic' && clientAuth !== 'body') throw new FormatError(`unsupported oauth2 clientAuth "${clientAuth}"`);
      const a: OAuth2Auth = {
        type: 'oauth2',
        grant,
        tokenUrl: str(o.tokenUrl),
        clientId: str(o.clientId),
        clientSecret: str(o.clientSecret),
        clientAuth,
      };
      if (grant === 'authorization_code') {
        a.authUrl = str(o.authUrl);
        if (o.redirectUri !== undefined && o.redirectUri !== null && o.redirectUri !== '') {
          if (typeof o.redirectUri !== 'string' || !LOOPBACK_REDIRECT_RE.test(o.redirectUri)) {
            throw new FormatError('"auth.redirectUri" must be a loopback URL like http://127.0.0.1:8765/callback');
          }
          a.redirectUri = o.redirectUri;
        }
        if (o.pkce !== undefined && o.pkce !== null) {
          if (typeof o.pkce !== 'boolean') throw new FormatError('"auth.pkce" must be true or false');
          if (!o.pkce) a.pkce = false;
        }
      }
      if (o.scope) a.scope = str(o.scope);
      if (o.audience) a.audience = str(o.audience);
      if (o.extraParams !== undefined) {
        const ep = kvList(o.extraParams, 'auth.extraParams');
        if (ep.length) a.extraParams = ep;
      }
      return a;
    }
    default:
      throw new FormatError(`unknown auth type "${String(o.type)}"`);
  }
}

/** Parse and validate a request file's JSON text. Throws FormatError. */
export function parseRequest(text: string): ApiRequest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new FormatError(`invalid JSON: ${(e as Error).message}`);
  }
  return normalizeRequest(raw);
}

export function isRequestObject(raw: unknown): boolean {
  return typeof raw === 'object' && raw !== null && (raw as Record<string, unknown>).kind === 'request';
}

export function normalizeRequest(raw: unknown): ApiRequest {
  if (!isRequestObject(raw)) throw new FormatError('not a request file (missing "kind": "request")');
  const o = raw as Record<string, unknown>;
  const version = typeof o.version === 'number' ? o.version : FORMAT_VERSION;
  if (version > FORMAT_VERSION) {
    throw new FormatError(`request file version ${version} is newer than supported version ${FORMAT_VERSION}`);
  }
  const method = str(o.method, 'GET').toUpperCase();
  if (!(HTTP_METHODS as readonly string[]).includes(method)) throw new FormatError(`unsupported method "${method}"`);
  const req: ApiRequest = {
    kind: 'request',
    version: FORMAT_VERSION,
    name: str(o.name, 'Untitled'),
    method: method as HttpMethod,
    url: str(o.url),
    params: kvList(o.params, 'params'),
    headers: kvList(o.headers, 'headers'),
    body: parseBody(o.body),
    auth: parseAuth(o.auth),
  };
  if (typeof o.seq === 'number') req.seq = o.seq;
  const pathParams = kvList(o.pathParams, 'pathParams');
  if (pathParams.length) req.pathParams = pathParams;
  parseProtocol(o, req);
  const expect = parseExpect(o.expect);
  if (expect) req.expect = expect;
  const capture = parseCaptures(o.capture);
  if (capture) req.capture = capture;
  const scripts = parseScripts(o.scripts);
  if (scripts) req.scripts = scripts;
  const preRun = parsePreRun(o.preRun);
  if (preRun) req.preRun = preRun;
  const settings = parseSettings(o.settings);
  if (settings) req.settings = settings;
  const mock = parseMock(o.mock);
  if (mock) req.mock = mock;
  const origin = parseOrigin(o.origin);
  if (origin) req.origin = origin;
  if (typeof o.docs === 'string' && o.docs) req.docs = o.docs;
  return req;
}

function parseProtocol(o: Record<string, unknown>, req: ApiRequest): void {
  const p = o.protocol === undefined || o.protocol === null ? 'http' : o.protocol;
  if (typeof p !== 'string' || !(PROTOCOLS as readonly string[]).includes(p)) throw new FormatError(`unknown protocol "${String(o.protocol)}" (expected http, websocket, sse, grpc or socketio)`);
  if (p !== 'grpc' && o.grpc !== undefined) throw new FormatError('"grpc" is only allowed with "protocol": "grpc"');
  if (p !== 'socketio' && o.socketio !== undefined) throw new FormatError('"socketio" is only allowed with "protocol": "socketio"');
  if (p === 'http') {
    if (o.websocket !== undefined) throw new FormatError('"websocket" is only allowed with "protocol": "websocket"');
    return;
  }
  req.protocol = p as Protocol;
  if (p === 'grpc') {
    req.method = 'GET';
    if (o.websocket !== undefined) throw new FormatError('"websocket" is only allowed with "protocol": "websocket"');
    if (req.body.type !== 'none' && req.body.type !== 'json') throw new FormatError(`grpc message must be body type json or none (got "${req.body.type}")`);
    const g = o.grpc;
    if (g === undefined || g === null || typeof g !== 'object' || Array.isArray(g)) throw new FormatError('"grpc" must be an object with "service" and "method"');
    const go = g as Record<string, unknown>;
    const name = (k: 'service' | 'method'): string => {
      const v = go[k] ?? '';
      if (typeof v !== 'string' || (v !== '' && !GRPC_NAME_RE.test(v))) throw new FormatError(`"grpc.${k}" must be a name like helloworld.Greeter / SayHello`);
      return v;
    };
    const paths = (k: 'protoFiles' | 'importPaths'): string[] | undefined => {
      const v = go[k];
      if (v === undefined || v === null) return undefined;
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !GRPC_PATH_RE.test(x))) throw new FormatError(`"grpc.${k}" must be an array of workspace-relative paths`);
      return v.length ? [...(v as string[])] : undefined;
    };
    const opts: GrpcOptions = { service: name('service'), method: name('method') };
    const pf = paths('protoFiles');
    const ip = paths('importPaths');
    if (pf) opts.protoFiles = pf;
    if (ip) opts.importPaths = ip;
    if (go.compression !== undefined && go.compression !== null && go.compression !== 'none') {
      if (go.compression !== 'gzip' && go.compression !== 'deflate') throw new FormatError('"grpc.compression" must be "gzip", "deflate" or "none"');
      opts.compression = go.compression;
    }
    req.grpc = opts;
    return;
  }
  if (p === 'socketio') {
    req.method = 'GET';
    if (o.websocket !== undefined) throw new FormatError('"websocket" is only allowed with "protocol": "websocket"');
    if (!WS_BODY_TYPES.includes(req.body.type)) throw new FormatError(`socketio emit draft must be body type none, text or json (got "${req.body.type}")`);
    const so = o.socketio;
    if (so === undefined || so === null) return;
    if (typeof so !== 'object' || Array.isArray(so)) throw new FormatError('"socketio" must be an object');
    const s = so as Record<string, unknown>;
    const opts: SocketIoOptions = {};
    if (s.path !== undefined && s.path !== null && s.path !== '') {
      if (typeof s.path !== 'string' || !SIO_PATH_RE.test(s.path)) throw new FormatError('"socketio.path" must be a path starting with /');
      opts.path = s.path;
    }
    if (s.event !== undefined && s.event !== null && s.event !== '') {
      if (typeof s.event !== 'string' || !SIO_EVENT_RE.test(s.event)) throw new FormatError('"socketio.event" must be a single-line event name (1-200 chars)');
      if (SIO_RESERVED_EVENTS.includes(s.event)) throw new FormatError(`"socketio.event" cannot be the reserved name "${s.event}"`);
      opts.event = s.event;
    }
    if (opts.path !== undefined || opts.event !== undefined) req.socketio = opts;
    return;
  }
  if (p === 'sse') {
    if (req.method !== 'GET') throw new FormatError('sse requests must use method GET');
    if (req.body.type !== 'none') throw new FormatError('sse requests cannot have a body');
    if (o.websocket !== undefined) throw new FormatError('"websocket" is only allowed with "protocol": "websocket"');
    return;
  }
  // websocket
  req.method = 'GET';
  if (!WS_BODY_TYPES.includes(req.body.type)) throw new FormatError(`websocket message draft must be body type none, text or json (got "${req.body.type}")`);
  if (o.websocket !== undefined && o.websocket !== null) {
    if (typeof o.websocket !== 'object' || Array.isArray(o.websocket)) throw new FormatError('"websocket" must be an object');
    const w = o.websocket as Record<string, unknown>;
    if (w.subprotocols !== undefined) {
      if (!Array.isArray(w.subprotocols) || w.subprotocols.some((x) => typeof x !== 'string' || !TOKEN_RE.test(x))) {
        throw new FormatError('"websocket.subprotocols" must be an array of protocol names (letters, digits and !#$%&\'*+.^_`|~-)');
      }
      if (new Set(w.subprotocols).size !== w.subprotocols.length) throw new FormatError('"websocket.subprotocols" has duplicates');
      if (w.subprotocols.length) req.websocket = { subprotocols: [...(w.subprotocols as string[])] };
    }
  }
}

/** True for websocket / sse / grpc / socketio requests (not sent by the HTTP pipeline or the CLI runner). */
export function isStreaming(req: Pick<ApiRequest, 'protocol'>): boolean {
  return req.protocol === 'websocket' || req.protocol === 'sse' || req.protocol === 'grpc' || req.protocol === 'socketio';
}

export function newStreamRequest(name: string, protocol: 'websocket' | 'sse' | 'socketio', url = ''): ApiRequest {
  return { ...newRequest(name, 'GET', url), protocol };
}

function kvOut(list: FormField[]): FormField[] {
  return list.map((kv) => {
    const o: FormField = { name: kv.name, value: kv.value };
    if (kv.type === 'file') {
      o.type = 'file';
      if (kv.contentType) o.contentType = kv.contentType;
      if (kv.fileName) o.fileName = kv.fileName;
    }
    if (kv.description) o.description = kv.description;
    if (kv.enabled === false) o.enabled = false;
    return o;
  });
}

/** Serialize with a stable key order for clean diffs. */
export function serializeRequest(req: ApiRequest): string {
  if (req.protocol === 'sse' && req.body.type !== 'none') req = { ...req, body: { type: 'none' } };
  const body: RequestBody = { type: req.body.type };
  if (req.body.content !== undefined && req.body.type !== 'none') body.content = req.body.content;
  if (req.body.variables !== undefined && req.body.type === 'graphql') body.variables = req.body.variables;
  if (req.body.schemaFile && req.body.type === 'graphql') body.schemaFile = req.body.schemaFile;
  if (req.body.form !== undefined && (req.body.type === 'form-urlencoded' || req.body.type === 'form-data')) {
    body.form = kvOut(req.body.type === 'form-data' ? req.body.form : req.body.form.map((f) => ({ name: f.name, value: f.value, enabled: f.enabled })));
  }
  if (req.body.type === 'binary') body.file = req.body.file ?? '';
  let auth: Record<string, unknown>;
  switch (req.auth.type) {
    case 'basic':
      auth = { type: 'basic', username: req.auth.username, password: req.auth.password };
      break;
    case 'bearer':
      auth = req.auth.prefix !== undefined
        ? { type: 'bearer', token: req.auth.token, prefix: req.auth.prefix }
        : { type: 'bearer', token: req.auth.token };
      break;
    case 'awsv4':
      auth = { type: 'awsv4', accessKeyId: req.auth.accessKeyId, secretAccessKey: req.auth.secretAccessKey };
      if (req.auth.sessionToken) auth.sessionToken = req.auth.sessionToken;
      auth.region = req.auth.region;
      auth.service = req.auth.service;
      break;
    case 'digest':
      auth = { type: 'digest', username: req.auth.username, password: req.auth.password };
      break;
    case 'oauth2':
      auth = serializeOAuth2(req.auth);
      break;
    case 'inherit':
      auth = { type: 'inherit' };
      break;
    case 'ntlm':
      auth = { type: 'ntlm', username: req.auth.username, password: req.auth.password };
      if (req.auth.domain) auth.domain = req.auth.domain;
      if (req.auth.workstation) auth.workstation = req.auth.workstation;
      break;
    default:
      auth = { type: 'none' };
  }
  const out: Record<string, unknown> = {
    kind: 'request',
    version: FORMAT_VERSION,
  };
  if (req.protocol && req.protocol !== 'http') out.protocol = req.protocol;
  out.name = req.name;
  out.method = isStreaming(req) ? 'GET' : req.method;
  out.url = req.url;
  if (req.protocol === 'websocket' && req.websocket?.subprotocols?.length) out.websocket = { subprotocols: [...req.websocket.subprotocols] };
  if (req.protocol === 'grpc') {
    const g = req.grpc ?? { service: '', method: '' };
    const go: Record<string, unknown> = { service: g.service, method: g.method };
    if (g.protoFiles?.length) go.protoFiles = [...g.protoFiles];
    if (g.importPaths?.length) go.importPaths = [...g.importPaths];
    if (g.compression) go.compression = g.compression;
    out.grpc = go;
  }
  if (req.protocol === 'socketio' && (req.socketio?.path || req.socketio?.event)) {
    const so: Record<string, unknown> = {};
    if (req.socketio.path) so.path = req.socketio.path;
    if (req.socketio.event) so.event = req.socketio.event;
    out.socketio = so;
  }
  if (req.seq !== undefined) out.seq = req.seq;
  out.params = kvOut(req.params);
  if (req.pathParams?.length) out.pathParams = kvOut(req.pathParams);
  out.headers = kvOut(req.headers);
  out.body = body;
  out.auth = auth;
  const expect = serializeExpect(req.expect);
  if (expect) out.expect = expect;
  const capture = serializeCaptures(req.capture);
  if (capture) out.capture = capture;
  if (req.scripts && (req.scripts.pre || req.scripts.post)) {
    const sc: Record<string, string> = {};
    if (req.scripts.pre) sc.pre = req.scripts.pre;
    if (req.scripts.post) sc.post = req.scripts.post;
    out.scripts = sc;
  }
  const preRun = serializePreRun(req.preRun);
  if (preRun) out.preRun = preRun;
  const settings = serializeSettings(req.settings);
  if (settings) out.settings = settings;
  if (req.mock) {
    const m: Record<string, unknown> = { status: req.mock.status };
    if (req.mock.headers?.length) m.headers = kvOut(req.mock.headers);
    if (req.mock.body) m.body = req.mock.body;
    if (req.mock.delayMs) m.delayMs = req.mock.delayMs;
    out.mock = m;
  }
  if (req.docs) out.docs = req.docs;
  if (req.origin) {
    const g: Record<string, unknown> = { source: req.origin.source, op: req.origin.op };
    if (req.origin.operationId) g.operationId = req.origin.operationId;
    if (req.origin.base && Object.keys(req.origin.base).length) g.base = req.origin.base;
    out.origin = g;
  }
  return JSON.stringify(out, null, 2) + '\n';
}

/** Loopback redirect URIs only (RFC 8252 section 7.3); the port is required. */
export const LOOPBACK_REDIRECT_RE = /^http:\/\/(127\.0\.0\.1|localhost|\[::1\]):([1-9][0-9]{0,4})(\/[A-Za-z0-9._~/-]*)?$/;

/** OAuth2 auth object in stable key order. */
export function serializeOAuth2(a: OAuth2Auth): Record<string, unknown> {
  const code = a.grant === 'authorization_code';
  const out: Record<string, unknown> = { type: 'oauth2', grant: code ? 'authorization_code' : 'client_credentials' };
  if (code) out.authUrl = a.authUrl ?? '';
  out.tokenUrl = a.tokenUrl;
  out.clientId = a.clientId;
  out.clientSecret = a.clientSecret;
  if (a.scope) out.scope = a.scope;
  if (a.audience) out.audience = a.audience;
  if (code && a.redirectUri) out.redirectUri = a.redirectUri;
  if (code && a.pkce === false) out.pkce = false;
  out.clientAuth = a.clientAuth ?? 'basic';
  if (a.extraParams?.length) out.extraParams = kvOut(a.extraParams);
  return out;
}

/** File-name-safe slug. Keeps it readable; never empty. */
export function slugify(name: string): string {
  const s = name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 80)
    .replace(/[-.]+$/g, '');
  if (!s) return 'untitled';
  // Windows reserved device names (also with an extension, e.g. "con.txt").
  return /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/.test(s) ? `${s}-_` : s;
}

/** Pick a name not in `taken` by appending -2, -3, ... */
export function uniqueName(base: string, taken: Set<string>, ext = ''): string {
  let candidate = base + ext;
  let n = 2;
  while (taken.has(candidate.toLowerCase())) {
    candidate = `${base}-${n}${ext}`;
    n++;
  }
  taken.add(candidate.toLowerCase());
  return candidate;
}

/**
 * New Request name shortcut: "POST Create user" sets the method, "WS Chat" /
 * "SSE Feed" / "SIO Room" / "GRPC Ping" / "GraphQL Users" set the type.
 */
export function parseNewRequestName(input: string): { name: string; method?: HttpMethod; proto?: 'graphql' | 'websocket' | 'sse' | 'socketio' | 'grpc' } {
  const name = input.trim();
  const m = /^([A-Za-z.]+)\s+(.+)$/.exec(name);
  if (!m) return { name };
  const w = m[1].toUpperCase();
  if ((HTTP_METHODS as readonly string[]).includes(w)) return { name: m[2], method: w as HttpMethod };
  const protos: Record<string, 'graphql' | 'websocket' | 'sse' | 'socketio' | 'grpc'> = { WS: 'websocket', WEBSOCKET: 'websocket', SSE: 'sse', SIO: 'socketio', 'SOCKET.IO': 'socketio', SOCKETIO: 'socketio', GRPC: 'grpc', GRAPHQL: 'graphql', GQL: 'graphql' };
  return protos[w] ? { name: m[2], proto: protos[w] } : { name };
}
