/**
 * OpenAPI 3.0 / 3.1 importer (JSON or YAML). One-shot import, no sync.
 *
 * Libraries: js-yaml (MIT) parses YAML with its safe default schema;
 * @apidevtools/json-schema-ref-parser (MIT) dereferences internal $refs with
 * external resolution disabled (an imported file never makes Plainwire fetch
 * a URL or read another file); openapi-sampler (MIT) builds body samples
 * from schemas when the spec has no example.
 *
 * Swagger 2.0 input is converted to OpenAPI 3.0 first with swagger2openapi
 * (BSD-3-Clause), in memory, with $ref resolution off (no file or network access).
 *
 * Mapping: tags -> folders (first tag), servers -> environments (baseUrl,
 * server variables at their defaults), parameters -> query params / headers
 * with example values, request body example or schema sample, security
 * schemes -> auth with {{PLACEHOLDER}} variables listed (commented) in .env.
 */
import { dereference } from '@apidevtools/json-schema-ref-parser';
import { load as loadYaml } from 'js-yaml';
import { sample } from 'openapi-sampler';
import { ApiRequest, FormField, HttpMethod, KeyValue, newRequest, OAuth2Auth, RequestAuth } from '../model/schema';
import { emptyResult, ImportFolder, ImportResult } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

export const MAX_OPENAPI_BYTES = 20 * 1024 * 1024;
const METHODS: HttpMethod[] = ['GET', 'PUT', 'POST', 'DELETE', 'OPTIONS', 'HEAD', 'PATCH'];
const UNSUPPORTED_METHODS = ['trace'];

export function isOpenApi(doc: Any): boolean {
  return !!doc && typeof doc === 'object' && !Array.isArray(doc) && typeof doc.openapi === 'string' && /^3\.[01]\./.test(doc.openapi);
}

export function isSwagger2(doc: Any): boolean {
  return !!doc && typeof doc === 'object' && String(doc.swagger ?? '').startsWith('2');
}

/** Parse JSON or YAML text. Throws with a readable message. */
export function parseOpenApiText(text: string): Any {
  if (text.length > MAX_OPENAPI_BYTES) throw new Error(`file is larger than ${MAX_OPENAPI_BYTES / 1024 / 1024} MB`);
  const t = text.replace(/^\uFEFF/, '');
  if (/^\s*[{[]/.test(t)) {
    try {
      return JSON.parse(t);
    } catch {
      /* YAML is a superset of JSON; fall through for a better error */
    }
  }
  return loadYaml(t);
}

/** Text looks like an OpenAPI document (cheap check before a full parse). */
export function looksLikeOpenApiText(text: string): boolean {
  return /^\s*["']?(openapi|swagger)["']?\s*:/m.test(text);
}

const s = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));

/** UPPER_SNAKE variable name from a security scheme name. */
export function varName(...parts: string[]): string {
  return (
    parts
      .join('_')
      .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
      .toUpperCase()
      .replace(/[^A-Z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 60) || 'SECRET'
  );
}

export function firstExample(o: Any, warn?: (m: string) => void, where?: string): { found: boolean; value?: unknown } {
  if (!o || typeof o !== 'object') return { found: false };
  if (o.example !== undefined) return { found: true, value: o.example };
  if (o.examples && typeof o.examples === 'object' && !Array.isArray(o.examples)) {
    for (const ex of Object.values<Any>(o.examples)) {
      if (ex && typeof ex === 'object' && ex.value !== undefined) return { found: true, value: ex.value };
      if (ex && typeof ex === 'object' && ex.externalValue && warn) warn(`${where}: externalValue example not fetched (${s(ex.externalValue)}).`);
    }
  }
  const sc = o.schema;
  if (sc && typeof sc === 'object') {
    if (sc.example !== undefined) return { found: true, value: sc.example };
    if (Array.isArray(sc.examples) && sc.examples.length) return { found: true, value: sc.examples[0] };
    if (sc.default !== undefined) return { found: true, value: sc.default };
    if (Array.isArray(sc.enum) && sc.enum.length) return { found: true, value: sc.enum[0] };
  }
  return { found: false };
}

function paramValue(v: unknown): string {
  if (Array.isArray(v)) return v.map(s).join(',');
  return s(v);
}

/** Schema features the sampler cannot represent faithfully. */
function composedNote(schema: Any, seen = new Set<Any>(), depth = 0): string[] {
  if (!schema || typeof schema !== 'object' || seen.has(schema) || depth > 12) return [];
  seen.add(schema);
  const out: string[] = [];
  if (Array.isArray(schema.oneOf) || Array.isArray(schema.anyOf)) out.push('oneOf/anyOf (first alternative used)');
  if (schema.discriminator) out.push('discriminator');
  if (Array.isArray(schema.allOf)) {
    const types = new Set(schema.allOf.map((x: Any) => x?.type).filter(Boolean));
    if (types.size > 1 || schema.allOf.some((x: Any) => x && (x.oneOf || x.anyOf || x.not))) out.push('complex allOf (merged best-effort)');
  }
  if (schema.not) out.push('not');
  for (const k of ['properties', 'patternProperties']) {
    if (schema[k] && typeof schema[k] === 'object') for (const v of Object.values(schema[k])) out.push(...composedNote(v, seen, depth + 1));
  }
  for (const k of ['items', 'additionalProperties']) if (schema[k] && typeof schema[k] === 'object') out.push(...composedNote(schema[k], seen, depth + 1));
  for (const k of ['allOf', 'oneOf', 'anyOf']) if (Array.isArray(schema[k])) for (const v of schema[k]) out.push(...composedNote(v, seen, depth + 1));
  return out;
}

function schemaSample(schema: Any, spec: Any): unknown {
  try {
    return sample(schema, { skipReadOnly: true, quiet: true, maxSampleDepth: 8 } as Any, spec);
  } catch {
    return undefined;
  }
}

function pickMedia(content: Any): [string, Any] | undefined {
  if (!content || typeof content !== 'object') return undefined;
  const types = Object.keys(content);
  const rank = (t: string): number => {
    const x = t.toLowerCase();
    if (x === 'application/json') return 0;
    if (/\+json$|\/json/.test(x)) return 1;
    if (x === 'application/x-www-form-urlencoded') return 2;
    if (x === 'multipart/form-data') return 3;
    if (/xml/.test(x)) return 4;
    if (x.startsWith('text/')) return 5;
    return 6;
  };
  const t = [...types].sort((a, b) => rank(a) - rank(b))[0];
  return t ? [t, content[t] ?? {}] : undefined;
}

function setBody(req: ApiRequest, op: Any, spec: Any, warn: (m: string) => void, label: string): void {
  const rb = op.requestBody;
  if (!rb || typeof rb !== 'object') return;
  const picked = pickMedia(rb.content);
  if (!picked) return;
  const [ctype, media] = picked;
  const others = Object.keys(rb.content).filter((t) => t !== ctype);
  if (others.length) warn(`${label}: request body imported as ${ctype}; other content types not imported (${others.join(', ')}).`);
  const ex = firstExample(media, warn, label);
  const notes = ex.found ? [] : [...new Set(composedNote(media.schema))];
  const value = ex.found ? ex.value : media.schema ? schemaSample(media.schema, spec) : undefined;
  if (!ex.found && media.schema) {
    if (notes.length) warn(`${label}: body sample generated from a schema with ${notes.join(', ')}; check it before sending.`);
  }
  const lc = ctype.toLowerCase();
  if (/json/.test(lc)) {
    req.body = { type: 'json', content: value === undefined ? '' : typeof value === 'string' && !ex.found ? JSON.stringify(value) : typeof value === 'string' ? value : JSON.stringify(value, null, 2) };
    if (lc !== 'application/json') req.headers.push({ name: 'Content-Type', value: ctype });
  } else if (lc === 'application/x-www-form-urlencoded' || lc === 'multipart/form-data') {
    const props = media.schema?.properties ?? {};
    const obj = value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
    const keys = [...new Set([...Object.keys(props), ...Object.keys(obj)])];
    const form: FormField[] = [];
    const files: string[] = [];
    for (const k of keys) {
      const p = props[k] ?? {};
      const isFile = lc === 'multipart/form-data' && (p.format === 'binary' || p.format === 'base64' || p.contentMediaType || (p.type === 'array' && p.items?.format === 'binary'));
      if (isFile) {
        files.push(k);
        form.push({ name: k, value: '', type: 'file' });
      } else form.push({ name: k, value: paramValue(obj[k]) });
    }
    if (lc === 'multipart/form-data') req.body = { type: 'form-data', form };
    else req.body = { type: 'form-urlencoded', form };
    if (files.length) warn(`${label}: file field(s) ${files.join(', ')} need a file chosen before sending.`);
  } else if (/xml/.test(lc)) {
    req.body = { type: 'xml', content: typeof value === 'string' ? value : '' };
    if (typeof value !== 'string') warn(`${label}: XML body left empty (no string example in the spec).`);
    if (lc !== 'application/xml') req.headers.push({ name: 'Content-Type', value: ctype });
  } else if (lc.startsWith('text/')) {
    req.body = { type: 'text', content: value === undefined ? '' : s(value) };
    req.headers.push({ name: 'Content-Type', value: ctype });
  } else {
    req.body = { type: 'binary', file: '' };
    req.headers.push({ name: 'Content-Type', value: ctype });
    warn(`${label}: ${ctype} body imported as a file body; choose a file before sending.`);
  }
}

interface AuthOut {
  auth: RequestAuth;
  headers: KeyValue[];
  params: KeyValue[];
}

function applySecurity(op: Any, spec: Any, label: string, warn: (m: string) => void, hints: Set<string>): AuthOut {
  const out: AuthOut = { auth: { type: 'none' }, headers: [], params: [] };
  const reqs = Array.isArray(op.security) ? op.security : Array.isArray(spec.security) ? spec.security : [];
  if (!reqs.length) return out;
  const nonEmpty = reqs.filter((r: Any) => r && typeof r === 'object' && Object.keys(r).length);
  if (!nonEmpty.length) return out; // {} = optional auth; [] = none
  if (nonEmpty.length > 1) warn(`${label}: ${nonEmpty.length} alternative security requirements; the first (${Object.keys(nonEmpty[0]).join(' + ')}) was used.`);
  const schemes = spec.components?.securitySchemes ?? {};
  const cookies: string[] = [];
  for (const [name, scopes] of Object.entries<Any>(nonEmpty[0])) {
    const sc = schemes[name];
    if (!sc || typeof sc !== 'object') {
      warn(`${label}: security scheme "${name}" is not defined in components.securitySchemes; skipped.`);
      continue;
    }
    const setAuth = (a: RequestAuth): void => {
      if (out.auth.type !== 'none') warn(`${label}: more than one auth scheme required together; "${name}" was not applied.`);
      else out.auth = a;
    };
    const type = s(sc.type);
    const scheme = s(sc.scheme).toLowerCase();
    if (type === 'http' && scheme === 'basic') {
      const u = varName(name, 'username');
      const p = varName(name, 'password');
      hints.add(u).add(p);
      setAuth({ type: 'basic', username: `{{${u}}}`, password: `{{${p}}}` });
    } else if (type === 'http' && scheme === 'bearer') {
      const t = varName(name, 'token');
      hints.add(t);
      setAuth({ type: 'bearer', token: `{{${t}}}` });
    } else if (type === 'apiKey') {
      const v = varName(name);
      hints.add(v);
      const where = s(sc.in);
      // swaggo and many Swagger 2.0 specs model bearer auth as an apiKey "Authorization" header
      // whose value is "Bearer <token>". Import it as Bearer auth: a token with or without the
      // "Bearer " prefix is sent correctly (see bearerHeaderValue).
      if (where === 'header' && /^authorization$/i.test(s(sc.name))) setAuth({ type: 'bearer', token: `{{${v}}}` });
      else if (where === 'header') out.headers.push({ name: s(sc.name), value: `{{${v}}}` });
      else if (where === 'query') out.params.push({ name: s(sc.name), value: `{{${v}}}` });
      else if (where === 'cookie') cookies.push(`${s(sc.name)}={{${v}}}`);
      else warn(`${label}: API key "${name}" has unknown location "${where}"; skipped.`);
    } else if (type === 'oauth2' && sc.flows?.clientCredentials?.tokenUrl) {
      const id = varName(name, 'client_id');
      const sec = varName(name, 'client_secret');
      hints.add(id).add(sec);
      const a: OAuth2Auth = { type: 'oauth2', grant: 'client_credentials', tokenUrl: s(sc.flows.clientCredentials.tokenUrl), clientId: `{{${id}}}`, clientSecret: `{{${sec}}}`, clientAuth: 'basic' };
      if (Array.isArray(scopes) && scopes.length) a.scope = scopes.join(' ');
      setAuth(a);
      const otherFlows = Object.keys(sc.flows).filter((f) => f !== 'clientCredentials');
      if (otherFlows.length) warn(`${label}: OAuth2 "${name}" also offers ${otherFlows.join(', ')}; client credentials was used.`);
    } else if (type === 'oauth2' || type === 'openIdConnect') {
      const t = varName(name, 'access_token');
      hints.add(t);
      setAuth({ type: 'bearer', token: `{{${t}}}` });
      const flows = type === 'oauth2' ? Object.keys(sc.flows ?? {}).join(', ') : 'OpenID Connect';
      warn(`${label}: ${type === 'oauth2' ? `OAuth2 flow(s) ${flows}` : flows} for "${name}" not supported yet; imported as a bearer token placeholder {{${t}}}.`);
    } else {
      warn(`${label}: security scheme "${name}" (${type}${scheme ? ` ${scheme}` : ''}) is not supported; request imported without it.`);
    }
  }
  if (cookies.length) out.headers.push({ name: 'Cookie', value: cookies.join('; ') });
  return out;
}

function serverUrl(server: Any): string {
  let url = s(server?.url).trim();
  const vars = server?.variables && typeof server.variables === 'object' ? server.variables : {};
  url = url.replace(/\{([^}]+)\}/g, (m, k) => (vars[k] && vars[k].default !== undefined ? s(vars[k].default) : m));
  return url.replace(/\/+$/, '');
}

function opName(method: string, p: string, op: Any): string {
  const n = s(op.summary).trim() || s(op.operationId).trim() || `${method} ${p}`;
  return n.replace(/[\r\n]+/g, ' ').slice(0, 120);
}

/** Convert an already-dereferenced OpenAPI 3.x document. */
export function convertOpenApi(spec: Any, source: string, external = 0): ImportResult {
  const res = emptyResult(source);
  const warn = (m: string): void => {
    res.warnings.push(m);
  };
  const hints = new Set<string>();
  if (external) warn(`${external} external $ref(s) were not resolved (Plainwire never fetches files or URLs during import); affected parts may be empty.`);
  const title = s(spec.info?.title).trim() || 'OpenAPI';
  const root: ImportFolder = { name: title, folders: [], requests: [] };
  const byTag = new Map<string, ImportFolder>();
  if (Array.isArray(spec.tags)) {
    for (const t of spec.tags) {
      const n = s(t?.name).trim();
      if (n && !byTag.has(n)) byTag.set(n, { name: n, folders: [], requests: [] });
    }
  }
  const paths = spec.paths && typeof spec.paths === 'object' ? spec.paths : {};
  let ops = 0;
  for (const [p, item] of Object.entries<Any>(paths)) {
    if (!item || typeof item !== 'object') continue;
    if (Array.isArray(item.servers) && item.servers.length) warn(`${p}: path-level servers ignored (requests use {{baseUrl}} from the environment).`);
    for (const m of UNSUPPORTED_METHODS) if (item[m]) warn(`${m.toUpperCase()} ${p}: method not supported; skipped.`);
    for (const method of METHODS) {
      const op = item[method.toLowerCase()];
      if (!op || typeof op !== 'object') continue;
      ops++;
      const name = opName(method, p, op);
      const label = `"${name}" (${method} ${p})`;
      // path template -> example value or {{param}}
      const params = new Map<string, Any>();
      for (const prm of [...(Array.isArray(item.parameters) ? item.parameters : []), ...(Array.isArray(op.parameters) ? op.parameters : [])]) {
        if (prm && typeof prm === 'object' && prm.name && prm.in) params.set(`${prm.in}:${prm.name}`, prm);
      }
      let pathPart = p;
      const req = newRequest(name, method, '');
      req.origin = { source: 'openapi', op: `${method} ${p}` };
      if (typeof op.operationId === 'string' && op.operationId) req.origin.operationId = op.operationId;
      const cookieParts: string[] = [];
      for (const prm of params.values()) {
        const ex = firstExample(prm, warn, label);
        const val = ex.found ? paramValue(ex.value) : '';
        if (prm.in === 'path') {
          pathPart = pathPart.split(`{${prm.name}}`).join(ex.found ? encodeURIComponent(val) : `{{${prm.name}}}`);
        } else if (prm.in === 'query') {
          const kv: KeyValue = { name: s(prm.name), value: val };
          if (!prm.required && !ex.found) kv.enabled = false;
          req.params.push(kv);
        } else if (prm.in === 'header') {
          if (/^(accept|content-type|authorization)$/i.test(prm.name)) continue; // ignored by the OpenAPI spec
          const kv: KeyValue = { name: s(prm.name), value: val };
          if (!prm.required && !ex.found) kv.enabled = false;
          req.headers.push(kv);
        } else if (prm.in === 'cookie') {
          cookieParts.push(`${s(prm.name)}=${val}`);
        }
      }
      // leftover {x} placeholders without a declared parameter
      pathPart = pathPart.replace(/(?<!\{)\{([A-Za-z0-9_.-]+)\}(?!\})/g, '{{$1}}');
      req.url = `{{baseUrl}}${pathPart}`;
      if (Array.isArray(op.servers) && op.servers.length) warn(`${label}: operation-level servers ignored (requests use {{baseUrl}}).`);
      setBody(req, op, spec, warn, label);
      const sec = applySecurity(op, spec, label, warn, hints);
      req.auth = sec.auth;
      req.headers.push(...sec.headers);
      req.params.push(...sec.params);
      if (cookieParts.length) {
        const c = req.headers.find((h) => h.name.toLowerCase() === 'cookie');
        if (c) c.value = `${c.value}; ${cookieParts.join('; ')}`;
        else req.headers.push({ name: 'Cookie', value: cookieParts.join('; ') });
      }
      if (op.callbacks && Object.keys(op.callbacks).length) warn(`${label}: ${Object.keys(op.callbacks).length} callback(s) skipped (${Object.keys(op.callbacks).join(', ')}).`);
      const links = Object.values<Any>(op.responses ?? {}).reduce((n, r) => n + (r?.links ? Object.keys(r.links).length : 0), 0);
      if (links) warn(`${label}: ${links} response link(s) skipped.`);
      const docs = [s(op.summary) && s(op.description) ? s(op.description) : s(op.description) || '', op.operationId ? `operationId: ${s(op.operationId)}` : '', op.deprecated ? 'Deprecated in the API description.' : '']
        .map((x) => x.trim())
        .filter(Boolean)
        .join('\n\n');
      if (docs) req.docs = docs;
      const tags: string[] = Array.isArray(op.tags) ? op.tags.map(s).filter(Boolean) : [];
      if (tags.length > 1) warn(`${label}: tagged ${tags.join(', ')}; placed in "${tags[0]}" only.`);
      if (tags.length) {
        let f = byTag.get(tags[0]);
        if (!f) byTag.set(tags[0], (f = { name: tags[0], folders: [], requests: [] }));
        f.requests.push(req);
      } else root.requests.push(req);
    }
  }
  root.folders = [...byTag.values()].filter((f) => f.requests.length);
  if (spec.webhooks && typeof spec.webhooks === 'object' && Object.keys(spec.webhooks).length) warn(`${Object.keys(spec.webhooks).length} webhook(s) skipped (incoming requests, not something to send).`);
  if (!ops) res.skipped.push(`${source}: no operations found in "paths"`);
  else res.collections.push(root);

  // servers -> environments
  const servers = Array.isArray(spec.servers) && spec.servers.length ? spec.servers : [];
  const usedNames = new Set<string>();
  const envName = (base: string): string => {
    let n = base.slice(0, 80) || 'Server';
    let i = 2;
    while (usedNames.has(n.toLowerCase())) n = `${base.slice(0, 76)} ${i++}`;
    usedNames.add(n.toLowerCase());
    return n;
  };
  if (!servers.length) {
    const n = envName(`${title} - Local`);
    warn(`No servers in the API description; environment "${n}" uses http://localhost. Edit baseUrl in environments.json.`);
    res.environments.push({ name: n, vars: { baseUrl: 'http://localhost' }, unreadable: [] });
  }
  for (const sv of servers) {
    const url = serverUrl(sv);
    if (!/^https?:\/\//i.test(url)) warn(`Server "${s(sv?.url)}" is not an absolute http(s) URL; edit baseUrl in environments.json.`);
    if (/\{[^}]+\}/.test(url)) warn(`Server "${s(sv?.url)}" has variables without defaults; edit baseUrl in environments.json.`);
    const label = s(sv?.description).trim() || url || 'Server';
    res.environments.push({ name: envName(`${title} - ${label}`), vars: { baseUrl: url }, unreadable: [] });
  }
  if (hints.size) res.dotenvHints = [...hints];
  return res;
}


/**
 * Convert a Swagger 2.0 document to OpenAPI 3.0 with swagger2openapi. In memory only:
 * `resolve` stays off, so no file or URL is ever read. `patch` fixes common minor
 * errors and `warnOnly` keeps going on others; both are reported as notes.
 */
export async function convertSwagger2(doc: Any): Promise<{ spec: Any; notes: string[] }> {
  const { convertObj } = (await import('swagger2openapi')) as Any;
  const options: Any = { patch: true, warnOnly: true, resolve: false, resolveInternal: false, direct: false };
  let out: Any;
  try {
    out = await convertObj(structuredClone(doc), options);
  } catch (e) {
    throw new Error(`Swagger 2.0 conversion failed (${(e as Error).message.split('\n')[0]})`, { cause: e });
  }
  const spec = out?.openapi ?? options.openapi;
  if (!isOpenApi(spec)) throw new Error('Swagger 2.0 conversion did not produce an OpenAPI 3 document');
  const notes = [`Converted from Swagger 2.0 to OpenAPI ${spec.openapi} with swagger2openapi before import.`];
  // No "schemes" in the Swagger document gives scheme-relative servers ("//host/base").
  for (const sv of Array.isArray(spec.servers) ? spec.servers : []) {
    const u = s(sv?.url);
    if (!u.startsWith('//')) continue;
    const local = /^\/\/(localhost|127\.|\[::1\]|0\.0\.0\.0)/i.test(u);
    sv.url = (local ? 'http:' : 'https:') + u;
    notes.push(`Swagger "schemes" not set; server ${sv.url} assumes ${local ? 'http (local host)' : 'https'}.`);
  }
  const patches = Number(options.patches ?? out?.patches ?? 0);
  if (patches) notes.push(`swagger2openapi patched ${patches} minor error(s) in the Swagger document.`);
  for (const w of (Array.isArray(options.warnings) ? options.warnings : []).slice(0, 20)) notes.push(`Swagger conversion: ${s(w?.message ?? w).split('\n')[0]}`);
  return { spec, notes };
}

function countExternalRefs(o: Any, seen = new Set<Any>()): number {
  if (!o || typeof o !== 'object' || seen.has(o)) return 0;
  seen.add(o);
  let n = typeof o.$ref === 'string' && !o.$ref.startsWith('#') ? 1 : 0;
  for (const v of Object.values(o)) n += countExternalRefs(v, seen);
  return n;
}

/** Import OpenAPI text (JSON or YAML). Never reads other files or the network. */
/**
 * Parse and dereference an OpenAPI 3 document with the importer's safe
 * settings (no external, file or http $ref resolution). Throws a short
 * message for non-OpenAPI input.
 */
export async function loadOpenApiSpec(text: string): Promise<{ spec: Any; warnings: string[] }> {
  let doc: Any;
  try {
    doc = parseOpenApiText(text);
  } catch (e) {
    throw new Error(`not valid JSON or YAML (${(e as Error).message.split('\n')[0]})`, { cause: e });
  }
  const warnings: string[] = [];
  if (isSwagger2(doc)) {
    const c = await convertSwagger2(doc);
    doc = c.spec;
    warnings.push(...c.notes);
  }
  if (!isOpenApi(doc)) throw new Error('not an OpenAPI 3.0 / 3.1 document (or Swagger 2.0)');
  let spec: Any = doc;
  try {
    spec = await dereference(structuredClone(doc), { resolve: { external: false, file: false, http: false }, dereference: { circular: 'ignore' }, continueOnError: false } as Any);
  } catch (e) {
    warnings.push(`Some $refs could not be resolved (${(e as Error).message.split('\n')[0]}).`);
  }
  return { spec, warnings };
}

export async function importOpenApiText(text: string, source: string): Promise<ImportResult> {
  let doc: Any;
  try {
    doc = parseOpenApiText(text);
  } catch (e) {
    const r = emptyResult(source);
    r.skipped.push(`${source}: not valid JSON or YAML (${(e as Error).message.split('\n')[0]})`);
    return r;
  }
  const preWarn: string[] = [];
  if (isSwagger2(doc)) {
    try {
      const c = await convertSwagger2(doc);
      doc = c.spec;
      preWarn.push(...c.notes);
    } catch (e) {
      const r = emptyResult(source);
      r.skipped.push(`${source}: ${(e as Error).message}`);
      return r;
    }
  }
  if (!isOpenApi(doc)) {
    const r = emptyResult(source);
    r.skipped.push(`${source}: not an OpenAPI 3.0 / 3.1 or Swagger 2.0 document (missing or unsupported "openapi" version)`);
    return r;
  }
  const external = countExternalRefs(doc);
  let spec: Any = doc;
  try {
    spec = await dereference(structuredClone(doc), {
      resolve: { external: false, file: false, http: false },
      dereference: { circular: 'ignore' },
      continueOnError: false,
    } as Any);
  } catch (e) {
    preWarn.push(`Some $refs could not be resolved (${(e as Error).message.split('\n')[0]}); affected parts may be empty.`);
  }
  const r = convertOpenApi(spec, source, external);
  r.warnings.unshift(...preWarn);
  return r;
}
