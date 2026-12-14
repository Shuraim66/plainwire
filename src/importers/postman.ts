/**
 * Postman Collection v2.1 (and v2.0) importer, plus Postman environment files.
 * Read-only. Folder/collection auth is inherited the way Postman does it.
 */
import { ApiRequest, HTTP_METHODS, HttpMethod, KeyValue, newRequest, RequestAuth } from '../model/schema';
import { emptyResult, ImportEnvironment, ImportFolder, ImportResult } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const s = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : String(v));

export function isPostmanCollection(json: Any): boolean {
  return !!json && typeof json === 'object' && !!json.info && /schema\.getpostman\.com|postman/i.test(s(json.info.schema)) && Array.isArray(json.item);
}

export function isPostmanEnvironment(json: Any): boolean {
  return !!json && typeof json === 'object' && Array.isArray(json.values) && ('name' in json) && (s(json._postman_variable_scope) === 'environment' || s(json._postman_variable_scope) === 'globals' || json.values.every((v: Any) => v && 'key' in v));
}

function kvFromPostman(list: unknown): KeyValue[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x) => x && typeof x === 'object')
    .map((x: Any) => {
      const o: KeyValue = { name: s(x.key), value: s(x.value) };
      if (x.disabled === true) o.enabled = false;
      return o;
    });
}

/** Postman auth "array of {key,value}" or v2.0 object form -> map. */
function authParams(a: Any, type: string): Record<string, string> {
  const v = a?.[type];
  const out: Record<string, string> = {};
  if (Array.isArray(v)) for (const p of v) out[s(p?.key)] = s(p?.value);
  else if (v && typeof v === 'object') for (const [k, val] of Object.entries(v)) out[k] = s(val);
  return out;
}

function convertAuth(a: Any, warn: (m: string) => void, name: string): RequestAuth | 'inherit' {
  if (a === undefined || a === null) return 'inherit';
  const type = s(a.type);
  if (type === 'noauth' || type === '') return { type: 'none' };
  if (type === 'basic') {
    const p = authParams(a, 'basic');
    return { type: 'basic', username: p.username ?? '', password: p.password ?? '' };
  }
  if (type === 'bearer') {
    const p = authParams(a, 'bearer');
    return { type: 'bearer', token: p.token ?? '' };
  }
  if (type === 'apikey') {
    // Represented as a header/query param on the request (handled by caller via returned marker).
    return { type: 'none', ...{ __apikey: authParams(a, 'apikey') } } as Any;
  }
  warn(`"${name}": auth type "${type}" is not supported yet; imported with no auth.`);
  return { type: 'none' };
}

function parseUrl(u: Any): { url: string; params: KeyValue[]; pathVars: KeyValue[] } {
  if (typeof u === 'string') return { url: u, params: [], pathVars: [] };
  if (!u || typeof u !== 'object') return { url: '', params: [], pathVars: [] };
  let raw = s(u.raw);
  if (!raw) {
    const host = Array.isArray(u.host) ? u.host.join('.') : s(u.host);
    const p = Array.isArray(u.path) ? u.path.join('/') : s(u.path);
    raw = `${u.protocol ? s(u.protocol) + '://' : ''}${host}${u.port ? ':' + s(u.port) : ''}${p ? '/' + p : ''}`;
  }
  const params = kvFromPostman(u.query);
  const pathVars = kvFromPostman(u.variable);
  let url = raw;
  if (params.length) {
    const q = url.indexOf('?');
    if (q >= 0) url = url.slice(0, q);
  }
  return { url, params, pathVars };
}

export function convertPostmanRequest(item: Any, inherited: RequestAuth, warn: (m: string) => void): ApiRequest {
  const name = s(item.name) || 'Untitled';
  const r = typeof item.request === 'string' ? { url: item.request, method: 'GET' } : item.request ?? {};
  const method = s(r.method || 'GET').toUpperCase();
  const okMethod = (HTTP_METHODS as readonly string[]).includes(method);
  if (!okMethod) warn(`"${name}": method ${method} not supported; imported as GET.`);
  const { url, params, pathVars } = parseUrl(r.url);
  const req = newRequest(name, (okMethod ? method : 'GET') as HttpMethod, url);
  // Postman :pathVar -> literal value (or {{pathVar}} when empty) so it stays editable.
  for (const v of pathVars) {
    const re = new RegExp(`(/):${v.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[/?#]|$)`);
    req.url = req.url.replace(re, `$1${v.value || `{{${v.name}}}`}`);
  }
  req.params = params;
  req.headers = kvFromPostman(r.header);

  const b = r.body;
  if (b && b.mode && b.disabled !== true) {
    switch (b.mode) {
      case 'raw': {
        const lang = s(b.options?.raw?.language).toLowerCase();
        const ct = req.headers.find((h) => h.name.toLowerCase() === 'content-type')?.value.toLowerCase() ?? '';
        const type = lang === 'json' || ct.includes('json') ? 'json' : lang === 'xml' || ct.includes('xml') ? 'xml' : 'text';
        req.body = { type, content: s(b.raw) };
        break;
      }
      case 'urlencoded':
        req.body = { type: 'form-urlencoded', form: kvFromPostman(b.urlencoded) };
        break;
      case 'formdata': {
        const all: Any[] = Array.isArray(b.formdata) ? b.formdata : [];
        const files = all.filter((f) => f?.type === 'file');
        if (files.length) warn(`"${name}": ${files.length} file field(s) in form-data not supported yet; skipped.`);
        req.body = { type: 'form-data', form: kvFromPostman(all.filter((f) => f?.type !== 'file')) };
        break;
      }
      case 'graphql':
        req.body = { type: 'graphql', content: s(b.graphql?.query), variables: s(b.graphql?.variables) };
        break;
      case 'file':
        warn(`"${name}": binary file body not supported yet; body dropped.`);
        break;
      default:
        warn(`"${name}": body mode "${s(b.mode)}" not supported; body dropped.`);
    }
  }

  const a = convertAuth(r.auth, warn, name);
  const effective: Any = a === 'inherit' ? inherited : a;
  if (effective.__apikey) {
    const p = effective.__apikey as Record<string, string>;
    const key = p.key || 'X-API-Key';
    if ((p.in ?? 'header') === 'query') req.params.push({ name: key, value: p.value ?? '' });
    else req.headers.push({ name: key, value: p.value ?? '' });
    req.auth = { type: 'none' };
  } else {
    req.auth = effective as RequestAuth;
  }

  const events: Any[] = Array.isArray(item.event) ? item.event : [];
  const scripts = events.filter((e) => Array.isArray(e?.script?.exec) ? e.script.exec.some((l: Any) => s(l).trim()) : s(e?.script?.exec).trim());
  if (scripts.length) {
    // Recognize the most common test: pm.response.to.have.status(200)
    for (const e of scripts) {
      const code = Array.isArray(e.script.exec) ? e.script.exec.join('\n') : s(e.script.exec);
      const m = /pm\.response\.to\.have\.status\((\d{3})\)/.exec(code) ?? /responseCode\.code\s*===?\s*(\d{3})/.exec(code);
      if (m && e.listen === 'test') req.expect = { status: Number(m[1]) };
    }
    warn(`"${name}": ${scripts.length} script(s) (pre-request/test) not supported; ${req.expect ? 'status check kept, ' : ''}scripts skipped.`);
  }
  const desc = typeof r.description === 'string' ? r.description : s(r.description?.content);
  if (desc.trim()) req.docs = desc.trim();
  return req;
}

function walk(items: Any[], into: ImportFolder, inherited: RequestAuth, warn: (m: string) => void): void {
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    if (Array.isArray(it.item)) {
      const folder: ImportFolder = { name: s(it.name) || 'Folder', folders: [], requests: [] };
      const fa = convertAuth(it.auth, warn, s(it.name));
      walk(it.item, folder, fa === 'inherit' ? inherited : fa, warn);
      into.folders.push(folder);
    } else if (it.request !== undefined) {
      into.requests.push(convertPostmanRequest(it, inherited, warn));
    }
  }
}

export function importPostmanCollection(json: Any, source = 'Postman collection'): ImportResult {
  const res = emptyResult(source);
  const warn = (m: string) => res.warnings.push(m);
  if (!isPostmanCollection(json)) {
    res.skipped.push(`${source}: not a Postman v2.0/v2.1 collection`);
    return res;
  }
  if (/v1\.0\.0/.test(s(json.info.schema))) {
    res.skipped.push(`${source}: Postman v1 collections are not supported; re-export as v2.1`);
    return res;
  }
  const root: ImportFolder = { name: s(json.info.name) || 'Postman Collection', folders: [], requests: [] };
  const ca = convertAuth(json.auth, warn, root.name);
  walk(json.item, root, ca === 'inherit' ? { type: 'none' } : ca, warn);
  res.collections.push(root);
  if (Array.isArray(json.variable) && json.variable.length) {
    const vars: Record<string, string> = {};
    for (const v of json.variable) if (v && s(v.key) && v.disabled !== true) vars[s(v.key)] = s(v.value);
    res.environments.push({ name: root.name, vars, unreadable: [] });
    res.warnings.push(`Collection variables were imported as environment "${root.name}". Switch to it (or merge into your own environment) to resolve them.`);
  }
  const evs: Any[] = (Array.isArray(json.event) ? json.event : []).filter((e: Any) =>
    Array.isArray(e?.script?.exec) ? e.script.exec.some((l: Any) => s(l).trim()) : s(e?.script?.exec).trim());
  if (evs.length) res.warnings.push(`Collection-level scripts (${evs.length}) are not supported; skipped.`);
  return res;
}

export function importPostmanEnvironment(json: Any, source = 'Postman environment'): ImportResult {
  const res = emptyResult(source);
  if (!isPostmanEnvironment(json)) {
    res.skipped.push(`${source}: not a Postman environment`);
    return res;
  }
  const env: ImportEnvironment = { name: s(json.name) || 'imported', vars: {}, unreadable: [] };
  for (const v of json.values) {
    if (!v || !s(v.key)) continue;
    if (v.enabled === false) continue;
    env.vars[s(v.key)] = s(v.value);
    if (s(v.type) === 'secret') (env.secretKeys ??= []).push(s(v.key));
  }
  res.environments.push(env);
  return res;
}
