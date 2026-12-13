/**
 * Request file format, version 1.
 *
 * One request per JSON file anywhere under the `api/` folder. Folders are
 * collections. Files are pretty-printed with 2-space indent and a trailing
 * newline, keys in a stable order, so diffs stay small and readable.
 */

export const FORMAT_VERSION = 1;

export const HTTP_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'] as const;
export type HttpMethod = (typeof HTTP_METHODS)[number];

export interface KeyValue {
  name: string;
  value: string;
  /** Defaults to true when omitted. */
  enabled?: boolean;
}

export type BodyType = 'none' | 'json' | 'text' | 'xml' | 'form-urlencoded' | 'form-data' | 'graphql';

export interface RequestBody {
  type: BodyType;
  /** Raw content for json/text/xml/graphql (graphql: the query). */
  content?: string;
  /** GraphQL variables as a JSON string. */
  variables?: string;
  /** Fields for form-urlencoded / form-data. */
  form?: KeyValue[];
}

export type RequestAuth =
  | { type: 'none' }
  | { type: 'basic'; username: string; password: string }
  | { type: 'bearer'; token: string; prefix?: string };

export interface RequestExpect {
  /** Expected HTTP status. When omitted, the runner treats any 2xx as pass. */
  status?: number;
}

export interface ApiRequest {
  kind: 'request';
  version: number;
  name: string;
  method: HttpMethod;
  url: string;
  /** Optional sort order inside its folder (lower first). Ties sort by name. */
  seq?: number;
  params: KeyValue[];
  headers: KeyValue[];
  body: RequestBody;
  auth: RequestAuth;
  expect?: RequestExpect;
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

const BODY_TYPES: BodyType[] = ['none', 'json', 'text', 'xml', 'form-urlencoded', 'form-data', 'graphql'];

function parseBody(v: unknown): RequestBody {
  if (v === undefined || v === null) return { type: 'none' };
  if (typeof v !== 'object') throw new FormatError('"body" must be an object');
  const o = v as Record<string, unknown>;
  const type = str(o.type, 'none') as BodyType;
  if (!BODY_TYPES.includes(type)) throw new FormatError(`unknown body type "${type}"`);
  const body: RequestBody = { type };
  if (o.content !== undefined) body.content = str(o.content);
  if (o.variables !== undefined) body.variables = str(o.variables);
  if (o.form !== undefined) body.form = kvList(o.form, 'body.form');
  return body;
}

function parseAuth(v: unknown): RequestAuth {
  if (v === undefined || v === null) return { type: 'none' };
  if (typeof v !== 'object') throw new FormatError('"auth" must be an object');
  const o = v as Record<string, unknown>;
  switch (o.type) {
    case undefined:
    case 'none':
      return { type: 'none' };
    case 'basic':
      return { type: 'basic', username: str(o.username), password: str(o.password) };
    case 'bearer': {
      const a: RequestAuth = { type: 'bearer', token: str(o.token) };
      if (o.prefix !== undefined) a.prefix = str(o.prefix);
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
  if (o.expect && typeof o.expect === 'object') {
    const s = (o.expect as Record<string, unknown>).status;
    if (typeof s === 'number') req.expect = { status: s };
  }
  if (typeof o.docs === 'string' && o.docs) req.docs = o.docs;
  return req;
}

function kvOut(list: KeyValue[]): KeyValue[] {
  return list.map((kv) => (kv.enabled === false ? { name: kv.name, value: kv.value, enabled: false } : { name: kv.name, value: kv.value }));
}

/** Serialize with a stable key order for clean diffs. */
export function serializeRequest(req: ApiRequest): string {
  const body: RequestBody = { type: req.body.type };
  if (req.body.content !== undefined && req.body.type !== 'none') body.content = req.body.content;
  if (req.body.variables !== undefined && req.body.type === 'graphql') body.variables = req.body.variables;
  if (req.body.form !== undefined && (req.body.type === 'form-urlencoded' || req.body.type === 'form-data')) {
    body.form = kvOut(req.body.form);
  }
  let auth: RequestAuth;
  switch (req.auth.type) {
    case 'basic':
      auth = { type: 'basic', username: req.auth.username, password: req.auth.password };
      break;
    case 'bearer':
      auth = req.auth.prefix !== undefined
        ? { type: 'bearer', token: req.auth.token, prefix: req.auth.prefix }
        : { type: 'bearer', token: req.auth.token };
      break;
    default:
      auth = { type: 'none' };
  }
  const out: Record<string, unknown> = {
    kind: 'request',
    version: FORMAT_VERSION,
    name: req.name,
    method: req.method,
    url: req.url,
  };
  if (req.seq !== undefined) out.seq = req.seq;
  out.params = kvOut(req.params);
  out.headers = kvOut(req.headers);
  out.body = body;
  out.auth = auth;
  if (req.expect?.status !== undefined) out.expect = { status: req.expect.status };
  if (req.docs) out.docs = req.docs;
  return JSON.stringify(out, null, 2) + '\n';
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
