/**
 * Insomnia import: export format v4 (JSON, "__export_format": 4) and v5
 * (YAML or JSON, "type": "collection.insomnia.rest/5.x").
 *
 * - Folders (request_group) become folders; requests keep method, URL,
 *   query parameters, headers, body and basic/bearer/digest auth.
 * - Insomnia template tags: {{ _.name }} / {{name}} become {{name}}. Other
 *   Nunjucks tags ({% response ... %}, {% uuid %}, faker, ...) are left as-is
 *   and reported, because they would not resolve.
 * - Environments: the base environment is merged under each sub-environment.
 *   Literal secrets go to .env through the writer.
 * - Not imported (reported): gRPC / WebSocket / GraphQL-over-WS requests,
 *   OAuth2 / AWS / NTLM / API key auth, scripts, cookie jars, unit tests.
 */
import { load as loadYaml } from 'js-yaml';
import { FormField, HTTP_METHODS, HttpMethod, KeyValue, newRequest, RequestAuth, ApiRequest } from '../model/schema';
import { emptyResult, ImportFolder, ImportResult, fileImportNote } from './types';
import type { VarMap } from '../model/variables';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;
const s = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : String(v));

export function isInsomniaV4(json: Any): boolean {
  return !!json && typeof json === 'object' && json._type === 'export' && Array.isArray(json.resources) && Number(json.__export_format) >= 4;
}
export function isInsomniaV5(json: Any): boolean {
  return !!json && typeof json === 'object' && /^collection\.insomnia\.rest\/5/.test(s(json.type));
}
/** YAML text that looks like an Insomnia v5 export. */
export function looksLikeInsomniaYaml(text: string): boolean {
  return /^\s*type:\s*["']?collection\.insomnia\.rest\/5/m.test(text.slice(0, 2048));
}

/** {{ _.base_url }} / {{_['x']}} / {{ name }} -> {{name}}; returns names of unconvertible tags. */
export function convertTemplate(v: string, odd: Set<string>): string {
  const out = v.replace(/\{\{\s*_\.([A-Za-z0-9_$.-]+)\s*\}\}/g, '{{$1}}')
    .replace(/\{\{\s*_\[\s*['"]([^'"]+)['"]\s*\]\s*\}\}/g, '{{$1}}')
    .replace(/\{\{\s+([A-Za-z0-9_$.-]+)\s+\}\}/g, '{{$1}}');
  for (const m of out.matchAll(/\{%\s*([A-Za-z_]+)/g)) odd.add(m[1]);
  return out;
}

interface Ctx { warn: (m: string) => void; odd: Set<string> }

function kv(list: unknown, ctx: Ctx): KeyValue[] {
  return (Array.isArray(list) ? list : []).filter((x: Any) => x && s(x.name)).map((x: Any) => {
    const o: KeyValue = { name: convertTemplate(s(x.name), ctx.odd), value: convertTemplate(s(x.value), ctx.odd) };
    if (x.disabled === true) o.enabled = false;
    return o;
  });
}

function convertAuth(a: Any, name: string, ctx: Ctx): RequestAuth | { apiKey: KeyValue; addTo: string } {
  if (!a || typeof a !== 'object' || !a.type || a.type === 'none' || a.disabled === true) return { type: 'none' };
  const t = (v: unknown) => convertTemplate(s(v), ctx.odd);
  switch (a.type) {
    case 'basic': return { type: 'basic', username: t(a.username), password: t(a.password) };
    case 'digest': return { type: 'digest', username: t(a.username), password: t(a.password) };
    case 'bearer': {
      const r: RequestAuth = { type: 'bearer', token: t(a.token) };
      if (s(a.prefix) && s(a.prefix) !== 'Bearer') r.prefix = s(a.prefix);
      return r;
    }
    case 'apikey': return { apiKey: { name: t(a.key) || 'X-API-Key', value: t(a.value) }, addTo: s(a.addTo) };
    default:
      ctx.warn(`"${name}": ${s(a.type)} auth is not imported; set it up in the Auth tab.`);
      return { type: 'none' };
  }
}

function convertBody(req: ApiRequest, b: Any, name: string, ctx: Ctx): void {
  if (!b || typeof b !== 'object') return;
  const mime = s(b.mimeType).toLowerCase();
  const t = (v: unknown) => convertTemplate(s(v), ctx.odd);
  if (mime === 'application/x-www-form-urlencoded') req.body = { type: 'form-urlencoded', form: kv(b.params, ctx) };
  else if (mime === 'multipart/form-data') {
    const form: FormField[] = [];
    const paths: string[] = [];
    for (const p of Array.isArray(b.params) ? b.params : []) {
      if (!p || !s(p.name)) continue;
      if (p.type === 'file') {
        if (!s(p.fileName)) continue;
        form.push({ name: t(p.name), value: s(p.fileName), type: 'file', ...(p.disabled === true ? { enabled: false } : {}) });
        paths.push(s(p.fileName));
      } else form.push({ name: t(p.name), value: t(p.value), ...(p.disabled === true ? { enabled: false } : {}) });
    }
    if (paths.length) ctx.warn(fileImportNote(name, paths));
    req.body = { type: 'form-data', form };
  } else if (mime === 'application/graphql') {
    let q = s(b.text);
    let vars = '';
    try { const j = JSON.parse(q); q = s(j.query); vars = j.variables ? JSON.stringify(j.variables, null, 2) : ''; } catch { /* plain query */ }
    req.body = { type: 'graphql', content: t(q), variables: t(vars) };
  } else if (mime === 'application/octet-stream') {
    if (s(b.fileName)) { req.body = { type: 'binary', file: s(b.fileName) }; ctx.warn(fileImportNote(name, [s(b.fileName)])); }
  } else if (s(b.text)) {
    req.body = { type: mime.includes('json') ? 'json' : mime.includes('xml') ? 'xml' : 'text', content: t(b.text) };
  }
}

function convertRequest(r: Any, ctx: Ctx): ApiRequest | undefined {
  const name = s(r.name) || 'Untitled';
  const method = s(r.method || 'GET').toUpperCase();
  const ok = (HTTP_METHODS as readonly string[]).includes(method);
  if (!ok) ctx.warn(`"${name}": method ${method} not supported; imported as GET.`);
  const req = newRequest(name, (ok ? method : 'GET') as HttpMethod, convertTemplate(s(r.url), ctx.odd));
  req.params = kv(r.parameters, ctx);
  req.headers = kv(r.headers, ctx);
  convertBody(req, r.body, name, ctx);
  const a = convertAuth(r.authentication, name, ctx);
  if ('apiKey' in a) {
    if (a.addTo === 'queryParams') req.params.push(a.apiKey); else req.headers.push(a.apiKey);
  } else req.auth = a;
  const desc = s(r.description).trim();
  if (desc) req.docs = desc;
  const scripts = [r.preRequestScript, r.afterResponseScript, r.scripts?.preRequest, r.scripts?.afterResponse].filter((x) => s(x).trim());
  if (scripts.length) ctx.warn(`"${name}": Insomnia scripts are not converted (insomnia.* API); add pw.* scripts in the Scripts tab.`);
  return req;
}

function envsFrom(base: VarMap, subs: { name: string; data: Any }[], ctx: Ctx): ImportResult['environments'] {
  const flat = (d: Any): VarMap => {
    const o: VarMap = {};
    for (const [k, v] of Object.entries(d && typeof d === 'object' ? d : {})) {
      if (v !== null && typeof v === 'object') { ctx.warn(`Environment variable "${k}" is a nested object; imported as JSON text.`); o[k] = JSON.stringify(v); }
      else o[k] = convertTemplate(s(v), ctx.odd);
    }
    return o;
  };
  if (!subs.length) return Object.keys(base).length ? [{ name: 'Base', vars: base, unreadable: [] }] : [];
  return subs.map((e) => ({ name: e.name || 'Environment', vars: { ...base, ...flat(e.data) }, unreadable: [] }));
}

function finish(out: ImportResult, ctx: Ctx, skippedKinds: Map<string, number>): ImportResult {
  for (const [k, n] of skippedKinds) out.skipped.push(`${n} Insomnia ${k} item(s) not imported (only HTTP and GraphQL-over-HTTP requests are).`);
  if (ctx.odd.size) out.warnings.push(`Insomnia template tags not converted (they will not resolve): ${[...ctx.odd].map((t) => `{% ${t} %}`).join(', ')}. Replace them with captures, {{$uuid}}-style dynamic variables, or scripts.`);
  return out;
}

export function importInsomniaV4(json: Any, source = 'Insomnia export'): ImportResult {
  const out = emptyResult(source);
  const ctx: Ctx = { warn: (m) => out.warnings.push(m), odd: new Set() };
  const res: Any[] = json.resources.filter((r: Any) => r && typeof r === 'object' && r._id);
  const kids = new Map<string, Any[]>();
  for (const r of res) { const p = s(r.parentId); if (!kids.has(p)) kids.set(p, []); kids.get(p)!.push(r); }
  const skippedKinds = new Map<string, number>();
  const order = (a: Any, b: Any) => (Number(a.metaSortKey) || 0) - (Number(b.metaSortKey) || 0);
  const build = (parentId: string, into: ImportFolder) => {
    for (const r of (kids.get(parentId) ?? []).slice().sort(order)) {
      if (r._type === 'request_group') { const f: ImportFolder = { name: s(r.name) || 'Folder', folders: [], requests: [] }; build(r._id, f); into.folders.push(f); }
      else if (r._type === 'request') { const q = convertRequest(r, ctx); if (q) into.requests.push(q); }
      else if (['grpc_request', 'websocket_request', 'socketio_request'].includes(r._type)) skippedKinds.set(r._type, (skippedKinds.get(r._type) ?? 0) + 1);
    }
  };
  for (const ws of res.filter((r) => r._type === 'workspace')) {
    const f: ImportFolder = { name: s(ws.name) || 'Insomnia', folders: [], requests: [] };
    build(ws._id, f);
    if (f.requests.length || f.folders.length) out.collections.push(f);
    // Base environment: parent is the workspace; sub-environments: parent is the base.
    for (const base of res.filter((r) => r._type === 'environment' && r.parentId === ws._id)) {
      const subs = res.filter((r) => r._type === 'environment' && r.parentId === base._id).map((e) => ({ name: s(e.name), data: e.data }));
      const baseVars: VarMap = {};
      for (const [k, v] of Object.entries(base.data ?? {})) baseVars[k] = typeof v === 'object' && v !== null ? JSON.stringify(v) : convertTemplate(s(v), ctx.odd);
      out.environments.push(...envsFrom(baseVars, subs, ctx));
    }
  }
  if (!out.collections.length) {
    // Requests whose workspace is missing from the export: put them in one folder.
    const f: ImportFolder = { name: 'Insomnia', folders: [], requests: [] };
    for (const r of res.filter((x) => x._type === 'request')) { const q = convertRequest(r, ctx); if (q) f.requests.push(q); }
    if (f.requests.length) out.collections.push(f);
  }
  return finish(out, ctx, skippedKinds);
}

export function importInsomniaV5(json: Any, source = 'Insomnia export'): ImportResult {
  const out = emptyResult(source);
  const ctx: Ctx = { warn: (m) => out.warnings.push(m), odd: new Set() };
  const skippedKinds = new Map<string, number>();
  const walk = (items: unknown, into: ImportFolder) => {
    for (const it of Array.isArray(items) ? items : []) {
      if (!it || typeof it !== 'object') continue;
      if (Array.isArray(it.children)) { const f: ImportFolder = { name: s(it.name) || 'Folder', folders: [], requests: [] }; walk(it.children, f); into.folders.push(f); }
      else if (s(it.url) !== '' || it.method) {
        const kind = s(it.meta?.id).split('_')[0];
        if (['greq', 'ws-req', 'sio-req'].includes(kind) || /^wss?:/i.test(s(it.url))) { skippedKinds.set('streaming/gRPC', (skippedKinds.get('streaming/gRPC') ?? 0) + 1); continue; }
        const q = convertRequest(it, ctx);
        if (q) into.requests.push(q);
      }
    }
  };
  const root: ImportFolder = { name: s(json.name) || 'Insomnia', folders: [], requests: [] };
  walk(json.collection, root);
  if (root.requests.length || root.folders.length) out.collections.push(root);
  const env = json.environments;
  if (env && typeof env === 'object') {
    const base: VarMap = {};
    for (const [k, v] of Object.entries(env.data ?? {})) base[k] = typeof v === 'object' && v !== null ? JSON.stringify(v) : convertTemplate(s(v), ctx.odd);
    const subs = (Array.isArray(env.subEnvironments) ? env.subEnvironments : []).map((e: Any) => ({ name: s(e?.name), data: e?.data }));
    out.environments.push(...envsFrom(base, subs, ctx));
  }
  return finish(out, ctx, skippedKinds);
}

/** Parse Insomnia YAML text (v5). Undefined when it is not Insomnia. */
export function importInsomniaYaml(text: string, source: string): ImportResult | undefined {
  let j: unknown;
  try { j = loadYaml(text, { json: true }); } catch { return undefined; }
  return isInsomniaV5(j) ? importInsomniaV5(j, source) : undefined;
}
