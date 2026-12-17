/**
 * Postman Collection v2.1 (and v2.0) importer, plus Postman environment files.
 * Read-only. Folder/collection auth is inherited the way Postman does it.
 */
import { mapStreamingRequest } from './stream';
import { ApiRequest, FormField, HTTP_METHODS, HttpMethod, KeyValue, MAX_REDIRECTS_LIMIT, newRequest, OAuth2Auth, RequestAuth, RequestSettings } from '../model/schema';
import { convertPostmanTestScript, ExpectBuilder } from './assertions';
import { convertPmScript } from './pmScript';
import { emptyResult, fileImportNote, ImportEnvironment, ImportFolder, ImportResult } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const s = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : String(v));

export function isPostmanCollection(json: Any): boolean {
  return !!json && typeof json === 'object' && !!json.info && /schema\.getpostman\.com|postman/i.test(s(json.info.schema)) && Array.isArray(json.item);
}

/** Postman v1 collection export: { id, name, order[], folders[], requests[] } (no info/item). */
export function isPostmanV1Collection(json: Any): boolean {
  return !!json && typeof json === 'object' && !json.info && Array.isArray(json.requests) && Array.isArray(json.order) && 'name' in json;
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
  if (type === 'inherit') return 'inherit';
  if (type === 'noauth' || type === '') return { type: 'none' };
  if (type === 'basic') {
    const p = authParams(a, 'basic');
    return { type: 'basic', username: p.username ?? '', password: p.password ?? '' };
  }
  if (type === 'bearer') {
    const p = authParams(a, 'bearer');
    return { type: 'bearer', token: p.token ?? '' };
  }
  if (type === 'digest') {
    const p = authParams(a, 'digest');
    return { type: 'digest', username: p.username ?? '', password: p.password ?? '' };
  }
  if (type === 'awsv4') {
    const p = authParams(a, 'awsv4');
    const out: RequestAuth = { type: 'awsv4', accessKeyId: p.accessKey ?? '', secretAccessKey: p.secretKey ?? '', region: p.region ?? '', service: p.service ?? '' };
    if (p.sessionToken) out.sessionToken = p.sessionToken;
    return out;
  }
  if (type === 'apikey') {
    // Represented as a header/query param on the request (handled by caller via returned marker).
    return { type: 'none', ...{ __apikey: authParams(a, 'apikey') } } as Any;
  }
  if (type === 'oauth2') return convertOAuth2(a, warn, name);
  if (type === 'ntlm') {
    const p = authParams(a, 'ntlm');
    const out: RequestAuth = { type: 'ntlm', username: p.username ?? '', password: p.password ?? '' };
    if (p.domain) out.domain = p.domain;
    if (p.workstation) out.workstation = p.workstation;
    return out;
  }
  warn(`"${name}": auth type "${type}" is not supported yet; imported with no auth.`);
  return { type: 'none' };
}

/** Postman stores some oauth2 values (audience, resource) as { <uuid>: value } maps. */
function oneValue(v: unknown): string | undefined {
  if (v && typeof v === 'object' && !Array.isArray(v)) {
    const vals = Object.values(v as Record<string, unknown>).map(s).filter(Boolean);
    return vals.length === 1 ? vals[0] : vals.length ? undefined : '';
  }
  return s(v);
}

/**
 * Postman oauth2 auth: [{key, value}] with grant_type, accessTokenUrl, clientId, clientSecret, scope,
 * client_authentication ("header"|"body"), audience, resource, tokenRequestParams[{key,value,send_as,disabled}],
 * addTokenTo, headerPrefix. Postman's default grant (when unset) is authorization_code.
 */
function convertOAuth2(a: Any, warn: (m: string) => void, name: string): RequestAuth {
  const raw: Record<string, unknown> = {};
  const v = a?.oauth2;
  if (Array.isArray(v)) for (const p of v) raw[s(p?.key)] = p?.value;
  else if (v && typeof v === 'object') Object.assign(raw, v);
  const grant = s(raw.grant_type) || 'authorization_code';
  if (grant !== 'client_credentials') {
    const g = s(raw.grant_type) ? `"${grant}"` : `"${grant}" (Postman's default; grant not set)`;
    warn(`"${name}": auth type "oauth2" with grant ${g} is not supported (only client_credentials); imported with no auth.`);
    return { type: 'none' };
  }
  const tokenUrl = s(raw.accessTokenUrl).trim();
  if (!tokenUrl) {
    warn(`"${name}": auth type "oauth2" is not supported without a token URL (accessTokenUrl); imported with no auth.`);
    return { type: 'none' };
  }
  const out: OAuth2Auth = {
    type: 'oauth2',
    grant: 'client_credentials',
    tokenUrl,
    clientId: s(raw.clientId),
    clientSecret: s(raw.clientSecret),
    clientAuth: s(raw.client_authentication) === 'body' ? 'body' : 'basic',
  };
  if (s(raw.scope)) out.scope = s(raw.scope);
  const notes: string[] = [];
  const aud = oneValue(raw.audience);
  if (aud === undefined) notes.push('multiple audience values');
  else if (aud) out.audience = aud;
  const extra: KeyValue[] = [];
  const resource = oneValue(raw.resource);
  if (resource === undefined) notes.push('multiple resource values');
  else if (resource) extra.push({ name: 'resource', value: resource });
  for (const p of Array.isArray(raw.tokenRequestParams) ? (raw.tokenRequestParams as Any[]) : []) {
    if (!p || !s(p.key)) continue;
    const sendAs = s(p.send_as) || 'request_body';
    if (sendAs !== 'request_body') {
      notes.push(`token parameter "${s(p.key)}" (${sendAs})`);
      continue;
    }
    const kvp: KeyValue = { name: s(p.key), value: s(p.value) };
    if (p.disabled === true) kvp.enabled = false;
    extra.push(kvp);
  }
  if (extra.length) out.extraParams = extra;
  if (s(raw.addTokenTo) === 'queryParams') notes.push('token added to query params (header is used)');
  const prefix = s(raw.headerPrefix).trim();
  if (prefix && prefix !== 'Bearer') notes.push(`header prefix "${prefix}" ("Bearer" is used)`);
  if (notes.length) warn(`"${name}": oauth2 settings not supported; skipped: ${notes.join(', ')}.`);
  return out;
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
    // Drop the query (it comes from the query array) but keep a #fragment.
    const q = url.indexOf('?');
    if (q >= 0) { const h = url.indexOf('#', q); url = url.slice(0, q) + (h >= 0 ? url.slice(h) : ''); }
  }
  return { url, params, pathVars };
}

/**
 * Postman item.protocolProfileBehavior -> settings. strictSSL false keeps
 * verification OFF (imported as-is, warned loudly so it is a visible choice).
 */
function convertProtocolBehavior(p: Any, warn: (m: string) => void, name: string): RequestSettings | undefined {
  if (!p || typeof p !== 'object') return undefined;
  const st: RequestSettings = {};
  if (p.strictSSL === false) {
    st.verifySsl = false;
    warn(`"${name}": Postman "SSL certificate verification" is off for this request; imported as settings.verifySsl = false (TLS verification OFF, shown as a warning on every send). Turn it back on in the Settings tab if not needed.`);
  }
  if (p.followRedirects === false) st.followRedirects = false;
  if (typeof p.maxRedirects === 'number' && Number.isInteger(p.maxRedirects)) {
    const n = p.maxRedirects;
    if (n >= 0 && n <= MAX_REDIRECTS_LIMIT) { if (n !== 10) st.maxRedirects = n; }
    else warn(`"${name}": maxRedirects ${n} is outside 0..${MAX_REDIRECTS_LIMIT}; not imported.`);
  }
  return Object.keys(st).length ? st : undefined;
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
        // File fields keep their path (read only when sending); fields without a path are skipped.
        const all: Any[] = (Array.isArray(b.formdata) ? b.formdata : []).filter((f: Any) => f && typeof f === 'object');
        const form: FormField[] = [];
        let noPath = 0;
        const paths: string[] = [];
        for (const f of all) {
          if (f.type !== 'file') { form.push(...kvFromPostman([f])); continue; }
          const src = Array.isArray(f.src) ? f.src.filter((x: unknown) => typeof x === 'string' && x) : typeof f.src === 'string' && f.src ? [f.src] : [];
          if (!src.length) { noPath++; continue; }
          for (const p of src) {
            const ff: FormField = { name: s(f.key), value: p, type: 'file' };
            if (typeof f.contentType === 'string' && f.contentType) ff.contentType = f.contentType;
            if (f.disabled === true) ff.enabled = false;
            form.push(ff);
            paths.push(p);
          }
        }
        if (noPath) warn(`"${name}": ${noPath} file field(s) in form-data have no file path; skipped.`);
        if (paths.length) warn(fileImportNote(name, paths));
        req.body = { type: 'form-data', form };
        break;
      }
      case 'graphql':
        req.body = { type: 'graphql', content: s(b.graphql?.query), variables: s(b.graphql?.variables) };
        break;
      case 'file': {
        const src = typeof b.file?.src === 'string' ? b.file.src : '';
        if (!src) {
          warn(`"${name}": binary file body has no file path; body dropped.`);
          break;
        }
        req.body = { type: 'binary', file: src };
        warn(fileImportNote(name, [src]));
        break;
      }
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

  const scripts = nonEmptyScripts(item.event);
  if (scripts.length) {
    // Test scripts made only of simple assertions become declarative checks.
    // Anything else is converted pm.* -> pw.* and kept as a script (docs/SCRIPTING.md);
    // unsupported APIs are reported, never silently dropped.
    const eb = new ExpectBuilder();
    const notes: string[] = [];
    const pre: string[] = [];
    const post: string[] = [];
    let converted = 0;
    for (const e of scripts) {
      const listen = s(e.listen);
      const code = scriptCode(e);
      if (listen !== 'test' && listen !== 'prerequest') {
        notes.push(`${listen || 'unknown'} script skipped`);
        continue;
      }
      if (listen === 'test') {
        const probe = new ExpectBuilder();
        const r = convertPostmanTestScript(code, probe);
        if (!r.unsafe && !r.leftover && r.converted) {
          convertPostmanTestScript(code, eb);
          converted += r.converted;
          continue;
        }
      }
      const c = convertPmScript(code);
      (listen === 'test' ? post : pre).push(c.code);
      const kind = listen === 'test' ? 'post-request (test)' : 'pre-request';
      notes.push(c.unsupported.length ? `${kind} script kept as a pw.* script, but uses unsupported: ${c.unsupported.join(', ')} (those lines will fail when reached)` : `${kind} script converted to pw.*`);
    }
    req.expect = eb.apply(req.expect);
    if (pre.length || post.length) {
      req.scripts = {};
      if (pre.length) req.scripts.pre = pre.join('\n');
      if (post.length) req.scripts.post = post.join('\n');
    }
    if (notes.length) warn(`"${name}": ${converted ? `${converted} check(s) converted to expect; ` : ''}${notes.join('; ')}.`);
  }
  const settings = convertProtocolBehavior(item.protocolProfileBehavior, warn, name);
  if (settings) req.settings = settings;
  const examples = Array.isArray(item.response) ? item.response.length : 0;
  if (examples) warn(`"${name}": ${examples} saved example response(s) not imported.`);
  const desc = typeof r.description === 'string' ? r.description : s(r.description?.content);
  if (desc.trim()) req.docs = desc.trim();
  return mapStreamingRequest(req, 'Postman', warn);
}

function scriptCode(e: Any): string {
  return Array.isArray(e?.script?.exec) ? e.script.exec.map(s).join('\n') : s(e?.script?.exec);
}

function nonEmptyScripts(events: unknown): Any[] {
  return (Array.isArray(events) ? events : []).filter((e: Any) => scriptCode(e).trim());
}

function walk(items: Any[], into: ImportFolder, inherited: RequestAuth, warn: (m: string) => void): void {
  for (const it of items) {
    if (!it || typeof it !== 'object') continue;
    if (Array.isArray(it.item)) {
      const folder: ImportFolder = { name: s(it.name) || 'Folder', folders: [], requests: [] };
      const folderScripts = nonEmptyScripts(it.event);
      if (folderScripts.length) warn(`Folder "${folder.name}": ${folderScripts.length} folder-level script(s) not imported (only request-level scripts are); skipped.`);
      const fa = convertAuth(it.auth, warn, s(it.name));
      walk(it.item, folder, fa === 'inherit' ? inherited : fa, warn);
      into.folders.push(folder);
    } else if (it.request !== undefined) {
      into.requests.push(convertPostmanRequest(it, inherited, warn));
    } else {
      warn(`Item "${s(it.name) || '(unnamed)'}" has neither a request nor sub-items; skipped.`);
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
  const evs = nonEmptyScripts(json.event);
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
