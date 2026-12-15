/**
 * Thunder Client importer (clean-room, format interoperability only).
 *
 * Supported inputs, all read-only:
 *  1. Exported collection JSON  { client: "Thunder Client", collectionName, folders[], requests[] }
 *  2. Exported environment JSON { client: "Thunder Client", environmentName, data[] }
 *  3. Local data folders (globalStorage or <workspace>/thunder-tests):
 *     - legacy:  thunderCollection.json + thunderclient.json + thunderEnvironment.json
 *     - v3:      collections/tc_col_*.json (requests inline) + environments/tc_env_*.json
 *     - v4:      collections/<collection>/_info.json, sub-folders with _info.json,
 *                one request JSON file per request; environments/tc_env_*.json
 * See docs/THUNDER_FORMAT.md for the evidence behind these shapes.
 */
import { mapStreamingRequest } from './stream';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ApiRequest, BodyType, FormField, HTTP_METHODS, HttpMethod, KeyValue, newRequest, OAuth2Auth, RequestAuth } from '../model/schema';
import { convertThunderTest, describeThunderTest, ExpectBuilder } from './assertions';
import { emptyResult, fileImportNote, ImportEnvironment, ImportFolder, ImportResult } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Any = any;

const s = (v: unknown): string => (v === undefined || v === null ? '' : typeof v === 'string' ? v : String(v));
const lines = (v: unknown): string => (Array.isArray(v) ? v.map(s).join('\n') : s(v));

interface Settings {
  auth?: Any;
  headers?: Any[];
  tests?: Any[];
  options?: { baseUrl?: unknown };
}

function kv(list: unknown): KeyValue[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((x) => x && typeof x === 'object')
    .map((x: Any) => {
      const o: KeyValue = { name: s(x.name), value: s(x.value) };
      if (x.isDisabled === true) o.enabled = false;
      return o;
    });
}

function convertAuth(auth: Any, chain: Settings[], ctx: { warn: (m: string) => void; reqName: string }): RequestAuth {
  let a = auth;
  // "inherit" (or missing auth with a parent auth) resolves up the folder/collection chain.
  if (!a || a.type === 'inherit') {
    a = undefined;
    for (const st of chain) {
      if (st?.auth && st.auth.type && st.auth.type !== 'inherit') {
        a = st.auth;
        break;
      }
    }
  }
  if (!a || !a.type || a.type === 'none') return { type: 'none' };
  if (a.type === 'basic') {
    return { type: 'basic', username: s(a.basic?.username ?? a.username), password: s(a.basic?.password ?? a.password) };
  }
  if (a.type === 'bearer') {
    const out: RequestAuth = { type: 'bearer', token: s(a.bearer ?? a.token) };
    if (a.bearerPrefix !== undefined && a.bearerPrefix !== 'Bearer') out.prefix = s(a.bearerPrefix);
    return out;
  }
  if (a.type === 'oauth2') return convertOAuth2(a.oauth2 ?? {}, ctx);
  ctx.warn(`"${ctx.reqName}": auth type "${s(a.type)}" is not supported yet; imported with no auth.`);
  return { type: 'none' };
}

/**
 * Thunder oauth2 settings: { grantType, tokenUrl, clientId, clientSecret, clientAuth: "in-header"|"in-body",
 * scope, audience, resource, extraParams[{name, value, sendIn, sendTo, isDisabled}], tokenPrefix, ... }.
 * Only client_credentials maps onto our oauth2 auth; everything else is reported.
 */
function convertOAuth2(o: Any, ctx: { warn: (m: string) => void; reqName: string }): RequestAuth {
  const grant = s(o.grantType);
  if (grant !== 'client_credentials') {
    ctx.warn(`"${ctx.reqName}": auth type "oauth2" with grant "${grant || '(not set)'}" is not supported (only client_credentials); imported with no auth.`);
    return { type: 'none' };
  }
  if (!s(o.tokenUrl).trim()) {
    ctx.warn(`"${ctx.reqName}": auth type "oauth2" is not supported without a token URL; imported with no auth.`);
    return { type: 'none' };
  }
  const out: OAuth2Auth = {
    type: 'oauth2',
    grant: 'client_credentials',
    tokenUrl: s(o.tokenUrl).trim(),
    clientId: s(o.clientId),
    clientSecret: s(o.clientSecret),
    clientAuth: s(o.clientAuth) === 'in-body' ? 'body' : 'basic',
  };
  if (s(o.scope)) out.scope = s(o.scope);
  if (s(o.audience)) out.audience = s(o.audience);
  const extra: KeyValue[] = [];
  if (s(o.resource)) extra.push({ name: 'resource', value: s(o.resource) });
  const dropped: string[] = [];
  for (const p of Array.isArray(o.extraParams) ? o.extraParams : []) {
    if (!p || !s(p.name)) continue;
    const to = s(p.sendTo);
    if (to && to !== 'token' && to !== 'all') continue; // only sent to the authorize/refresh endpoints; irrelevant here
    const sendIn = s(p.sendIn) || 'body';
    if (sendIn !== 'body') {
      dropped.push(`${s(p.name)} (in ${sendIn})`);
      continue;
    }
    const kvp: KeyValue = { name: s(p.name), value: s(p.value) };
    if (p.isDisabled === true) kvp.enabled = false;
    extra.push(kvp);
  }
  if (extra.length) out.extraParams = extra;
  if (dropped.length) ctx.warn(`"${ctx.reqName}": oauth2 extra token parameter(s) sent outside the request body are not supported; skipped: ${dropped.join(', ')}.`);
  const prefix = s(o.tokenPrefix).trim();
  if (prefix && prefix !== 'Bearer') ctx.warn(`"${ctx.reqName}": oauth2 token prefix "${prefix}" is not supported; "Bearer" will be used.`);
  return out;
}

const BODY_MAP: Record<string, BodyType> = {
  json: 'json',
  text: 'text',
  xml: 'xml',
  formencode: 'form-urlencoded',
  formencoded: 'form-urlencoded',
  formdata: 'form-data',
  graphql: 'graphql',
  binary: 'binary',
  none: 'none',
};

/** Separate query string from URL when the params array mirrors it. */
export function splitUrlAndParams(url: string, params: KeyValue[]): { url: string; params: KeyValue[] } {
  if (!params.length) return { url, params };
  const q = url.indexOf('?');
  if (q < 0) return { url, params };
  return { url: url.slice(0, q), params };
}

/** Thunder prefixes a relative request URL with the nearest folder/collection `settings.options.baseUrl`. */
function applyBaseUrl(url: string, chain: Settings[]): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(url) || url.startsWith('{{')) return url;
  for (const st of chain) {
    const b = s(st?.options?.baseUrl);
    if (b) return b + url;
  }
  return url;
}

/** Request tests plus inherited folder/collection tests (Thunder merges them unless the request has the same check). */
function effectiveTests(r: Any, chain: Settings[]): Any[] {
  const own: Any[] = Array.isArray(r.tests) ? r.tests.filter((t: Any) => t && typeof t === 'object') : [];
  const all = [...own];
  const key = (t: Any) => `${s(t.type)}\u0000${s(t.custom)}\u0000${s(t.action)}`;
  const seen = new Set(own.map(key));
  for (const st of chain) {
    for (const t of Array.isArray(st?.tests) ? st.tests : []) {
      if (!t || typeof t !== 'object' || seen.has(key(t))) continue;
      seen.add(key(t));
      all.push(t);
    }
  }
  return all;
}

export function convertThunderRequest(r: Any, chain: Settings[], warn: (m: string) => void): ApiRequest {
  const name = s(r.name) || s(r.url) || 'Untitled';
  const method = s(r.method || 'GET').toUpperCase();
  const req = newRequest(name, ((HTTP_METHODS as readonly string[]).includes(method) ? method : 'GET') as HttpMethod, applyBaseUrl(s(r.url), chain));
  if (!(HTTP_METHODS as readonly string[]).includes(method)) warn(`"${name}": method ${method} not supported; imported as GET.`);

  // Path params (isPath) are substituted into the URL as {{name}}-free literal placeholders.
  const allParams: Any[] = Array.isArray(r.params) ? r.params : [];
  const pathParams = allParams.filter((p) => p?.isPath);
  const queryParams = kv(allParams.filter((p) => !p?.isPath));
  let url = req.url;
  for (const p of pathParams) {
    if (!s(p.name)) continue;
    // Empty value -> {{name}} placeholder (matches the Postman importer) so it is reported as a missing variable.
    const v = s(p.value) || `{{${s(p.name)}}}`;
    url = url.replace(new RegExp(`([/=]):${escapeRe(s(p.name))}(?=[/?#&]|$)`), `$1${v}`);
    url = url.replace(new RegExp(`(?<!\\{)\\{${escapeRe(s(p.name))}\\}(?!\\})`), v);
  }
  const split = splitUrlAndParams(url, queryParams);
  req.url = split.url;
  req.params = split.params;

  // Headers: request headers, then inherited folder/collection headers not overridden.
  const headers = kv(r.headers);
  const names = new Set(headers.map((h) => h.name.toLowerCase()));
  for (const st of chain) {
    for (const h of kv(st?.headers)) {
      if (!names.has(h.name.toLowerCase())) {
        headers.push(h);
        names.add(h.name.toLowerCase());
      }
    }
  }
  req.headers = headers;

  const b = r.body;
  if (b && b.type) {
    const t = BODY_MAP[s(b.type)];
    if (!t) {
      warn(`"${name}": body type "${s(b.type)}" not supported; body dropped.`);
    } else if (t === 'graphql') {
      req.body = { type: 'graphql', content: lines(b.graphql?.query ?? b.raw), variables: lines(b.graphql?.variables) };
    } else if (t === 'form-urlencoded' || t === 'form-data') {
      const form: FormField[] = kv(b.form);
      const files: Any[] = (Array.isArray(b.files) ? b.files : []).filter((f: Any) => f && typeof f === 'object');
      if (t === 'form-data') {
        const withPath = files.filter((f) => s(f.value));
        for (const f of withPath) {
          const ff: FormField = { name: s(f.name), value: s(f.value), type: 'file' };
          if (f.isDisabled === true) ff.enabled = false;
          form.push(ff);
        }
        if (files.length > withPath.length) warn(`"${name}": ${files.length - withPath.length} file field(s) in form-data have no file path; skipped.`);
        if (withPath.length) warn(fileImportNote(name, withPath.map((f) => s(f.value))));
      } else if (files.length) warn(`"${name}": ${files.length} file field(s) in a urlencoded form cannot be sent; skipped.`);
      req.body = { type: t, form };
    } else if (t === 'binary') {
      const p = s(b.binary);
      if (p) {
        req.body = { type: 'binary', file: p };
        warn(fileImportNote(name, [p]));
      } else warn(`"${name}": binary body has no file path; body dropped.`);
    } else if (t !== 'none') {
      req.body = { type: t, content: lines(b.raw) };
    }
  }

  req.auth = convertAuth(r.auth, chain, { warn, reqName: name });

  const tests = effectiveTests(r, chain);
  if (tests.length) {
    const eb = new ExpectBuilder();
    const skipped: string[] = [];
    for (const t of tests) if (!convertThunderTest(t, eb)) skipped.push(describeThunderTest(t));
    req.expect = eb.apply(req.expect);
    if (skipped.length) warn(`"${name}": ${skipped.length} test assertion(s) could not be converted; skipped: ${skipped.join('; ')}.`);
  }
  if (hasScript(r.preReq) || hasScript(r.postReq) || hasScript(r.preRequestScript) || hasScript(r.script)) warn(`"${name}": scripts are not supported; skipped.`);
  const docs = lines(r.docs).trim();
  if (docs) req.docs = docs;
  if (typeof r.sortNum === 'number') req.seq = r.sortNum;
  return mapStreamingRequest(req, 'Thunder Client', warn);
}

/** Thunder stores scripts as { runFilters, inlineScripts[{script}] } or strings; empty containers are not scripts. */
function hasScript(v: Any): boolean {
  if (!v) return false;
  if (typeof v === 'string') return !!v.trim();
  if (Array.isArray(v)) return v.some(hasScript);
  if (typeof v === 'object') {
    if (Array.isArray(v.inlineScripts) || Array.isArray(v.runFilters)) {
      return (v.inlineScripts ?? []).some((x: Any) => hasScript(x?.script ?? x)) || (v.runFilters ?? []).length > 0;
    }
    return true;
  }
  return false;
}

function escapeRe(x: string): string {
  return x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Normalize Thunder sortNums to 10, 20, ... within each folder. */
function renumber(f: ImportFolder): void {
  f.requests.sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
  f.requests.forEach((r, i) => (r.seq = (i + 1) * 10));
  f.folders.forEach(renumber);
}

/**
 * Build a folder tree for one collection from flat folder + request lists,
 * where items reference parents via containerId ("" = collection root).
 */
export function convertThunderCollection(col: Any, folders: Any[], requests: Any[], warn: (m: string) => void): ImportFolder {
  const root: ImportFolder = { name: s(col.colName ?? col.collectionName ?? col.name) || 'Thunder Collection', folders: [], requests: [] };
  const colSettings: Settings = col.settings ?? {};
  const byId = new Map<string, { node: ImportFolder; raw: Any }>();
  const sortedFolders = [...folders].sort((a, b) => (a.sortNum ?? 0) - (b.sortNum ?? 0));
  for (const f of sortedFolders) byId.set(s(f._id), { node: { name: s(f.name) || 'Folder', folders: [], requests: [] }, raw: f });
  // Effective parent ids; cycles are broken by re-homing the folder that closes the loop at the root.
  const parentOf = new Map<string, string>();
  for (const f of sortedFolders) if (f.containerId && byId.has(s(f.containerId))) parentOf.set(s(f._id), s(f.containerId));
  for (const f of sortedFolders) {
    const id = s(f._id);
    const me = byId.get(id)!;
    let cyclic = false;
    const seen = new Set<string>();
    for (let cur = parentOf.get(id); cur !== undefined && !seen.has(cur); cur = parentOf.get(cur)) {
      if (cur === id) { cyclic = true; break; }
      seen.add(cur);
    }
    if (cyclic) {
      parentOf.delete(id);
      warn(`Folder "${me.node.name}" is part of a containerId cycle; placed at collection root.`);
    }
    const pid = parentOf.get(id);
    const parent = pid !== undefined ? byId.get(pid) : undefined;
    (parent ? parent.node : root).folders.push(me.node);
    if (f.containerId && !parent && !cyclic) warn(`Folder "${me.node.name}" references a missing parent; placed at collection root.`);
  }
  const chainFor = (containerId: string): Settings[] => {
    const chain: Settings[] = [];
    let cur = containerId ? byId.get(containerId) : undefined;
    const seen = new Set<string>();
    while (cur && !seen.has(s(cur.raw._id))) {
      seen.add(s(cur.raw._id));
      chain.push(cur.raw.settings ?? {});
      cur = cur.raw.containerId ? byId.get(s(cur.raw.containerId)) : undefined;
    }
    chain.push(colSettings);
    return chain;
  };
  for (const r of requests) {
    const cid = s(r.containerId);
    const target = cid ? byId.get(cid)?.node ?? root : root;
    target.requests.push(convertThunderRequest(r, chainFor(cid), warn));
  }
  renumber(root);
  return root;
}

export function convertThunderEnvironment(env: Any): ImportEnvironment {
  const out: ImportEnvironment = { name: s(env.name ?? env.environmentName) || 'imported', vars: {}, unreadable: [] };
  const data: Any[] = Array.isArray(env.data) ? env.data : Array.isArray(env.variables) ? env.variables : [];
  for (const d of data) {
    if (!d || !s(d.name)) continue;
    if (d.encrypted) {
      // Values encrypted by the source app are never decrypted by us.
      out.unreadable.push(s(d.name));
      continue;
    }
    out.vars[s(d.name)] = s(d.value);
  }
  return out;
}

export function isThunderExport(json: Any): boolean {
  // Older exports use "client", newer ones "clientName".
  return !!json && typeof json === 'object' && /thunder/i.test(s(json.client ?? json.clientName)) && ('collectionName' in json || 'environmentName' in json);
}

/** Import from parsed JSON (an export file, or a legacy array file). */
export function importThunderJson(json: Any, source = 'Thunder Client export'): ImportResult {
  const res = emptyResult(source);
  const warn = (m: string) => res.warnings.push(m);
  const items: Any[] = Array.isArray(json) ? json : [json];
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    if ('collectionName' in item || ('colName' in item && Array.isArray(item.requests))) {
      res.collections.push(convertThunderCollection(item, item.folders ?? [], item.requests ?? [], warn));
    } else if ('environmentName' in item || ('data' in item && 'name' in item)) {
      res.environments.push(convertThunderEnvironment(item));
    } else {
      res.skipped.push(`Unrecognized item in ${source}`);
    }
  }
  if (!res.collections.length && !res.environments.length && !res.skipped.length) res.skipped.push(`${source}: no collections or environments found`);
  return res;
}

function readJson(file: string): Any {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function isDir(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

export type ThunderLayout = 'v4' | 'v3' | 'legacy' | 'none';

export function detectThunderLayout(dir: string): ThunderLayout {
  const cols = path.join(dir, 'collections');
  if (isDir(cols)) {
    const names = fs.readdirSync(cols);
    if (names.some((n) => n.startsWith('tc_col') && n.endsWith('.json'))) return 'v3';
    if (names.some((n) => isDir(path.join(cols, n)) && fs.existsSync(path.join(cols, n, '_info.json')))) return 'v4';
  }
  if (fs.existsSync(path.join(dir, 'thunderCollection.json')) || fs.existsSync(path.join(dir, 'thunderclient.json'))) return 'legacy';
  if (isDir(path.join(dir, 'environments'))) return 'v3';
  return 'none';
}

function readV4Folder(dir: string, colId: string, containerId: string, folders: Any[], requests: Any[], warn: (m: string) => void): void {
  for (const name of fs.readdirSync(dir).sort()) {
    if (name === '_info.json' || name.startsWith('.')) continue;
    const full = path.join(dir, name);
    if (isDir(full)) {
      const info = path.join(full, '_info.json');
      if (!fs.existsSync(info)) {
        warn(`Folder without _info.json skipped: ${full}`);
        continue;
      }
      try {
        const f = readJson(info);
        f.containerId = containerId;
        folders.push(f);
        readV4Folder(full, colId, s(f._id), folders, requests, warn);
      } catch (e) {
        warn(`Could not read ${info}: ${(e as Error).message}`);
      }
    } else if (name.endsWith('.json')) {
      try {
        const r = readJson(full);
        r.containerId = containerId;
        r.colId = colId;
        requests.push(r);
      } catch (e) {
        warn(`Could not read ${full}: ${(e as Error).message}`);
      }
    }
  }
}

function readEnvDir(dir: string, res: ImportResult): void {
  const envDir = path.join(dir, 'environments');
  if (isDir(envDir)) {
    for (const n of fs.readdirSync(envDir).sort()) {
      if (!n.startsWith('tc_env') || !n.endsWith('.json')) continue;
      try {
        res.environments.push(convertThunderEnvironment(readJson(path.join(envDir, n))));
      } catch (e) {
        res.skipped.push(`environments/${n}: ${(e as Error).message}`);
      }
    }
  }
  for (const legacy of ['thunderEnvironment.json', 'thunderLocalEnvironment.json']) {
    const f = path.join(dir, legacy);
    if (!fs.existsSync(f)) continue;
    try {
      const arr = readJson(f);
      for (const e of Array.isArray(arr) ? arr : []) res.environments.push(convertThunderEnvironment(e));
    } catch (e) {
      res.skipped.push(`${legacy}: ${(e as Error).message}`);
    }
  }
}

/** Import from a Thunder Client data folder. Read-only. */
export function importThunderDir(dir: string): ImportResult {
  const layout = detectThunderLayout(dir);
  const res = emptyResult(`Thunder Client data (${layout}) at ${dir}`);
  const warn = (m: string) => res.warnings.push(m);
  if (layout === 'v4') {
    const cols = path.join(dir, 'collections');
    const entries: { info: Any; dir: string }[] = [];
    for (const n of fs.readdirSync(cols)) {
      const cdir = path.join(cols, n);
      const info = path.join(cdir, '_info.json');
      if (!isDir(cdir) || !fs.existsSync(info)) continue;
      try {
        entries.push({ info: readJson(info), dir: cdir });
      } catch (e) {
        res.skipped.push(`${info}: ${(e as Error).message}`);
      }
    }
    entries.sort((a, b) => (a.info.sortNum ?? 0) - (b.info.sortNum ?? 0));
    for (const { info, dir: cdir } of entries) {
      const folders: Any[] = [];
      const requests: Any[] = [];
      readV4Folder(cdir, s(info._id), '', folders, requests, warn);
      res.collections.push(convertThunderCollection(info, folders, requests, warn));
    }
  } else if (layout === 'v3') {
    const cols = path.join(dir, 'collections');
    if (isDir(cols)) {
      const cs: Any[] = [];
      for (const n of fs.readdirSync(cols)) {
        if (!n.startsWith('tc_col') || !n.endsWith('.json')) continue;
        try {
          cs.push(readJson(path.join(cols, n)));
        } catch (e) {
          res.skipped.push(`collections/${n}: ${(e as Error).message}`);
        }
      }
      cs.sort((a, b) => (a.sortNum ?? 0) - (b.sortNum ?? 0));
      for (const c of cs) res.collections.push(convertThunderCollection(c, c.folders ?? [], c.requests ?? [], warn));
    }
  } else if (layout === 'legacy') {
    let cols: Any[] = [];
    let reqs: Any[] = [];
    try {
      const f = path.join(dir, 'thunderCollection.json');
      if (fs.existsSync(f)) cols = readJson(f);
    } catch (e) {
      res.skipped.push(`thunderCollection.json: ${(e as Error).message}`);
    }
    try {
      const f = path.join(dir, 'thunderclient.json');
      if (fs.existsSync(f)) reqs = readJson(f);
    } catch (e) {
      res.skipped.push(`thunderclient.json: ${(e as Error).message}`);
    }
    if (!Array.isArray(cols)) cols = [];
    if (!Array.isArray(reqs)) reqs = [];
    const known = new Set(cols.map((c) => s(c._id)));
    cols.sort((a, b) => (a.sortNum ?? 0) - (b.sortNum ?? 0));
    for (const c of cols) {
      res.collections.push(convertThunderCollection(c, c.folders ?? [], reqs.filter((r) => s(r.colId) === s(c._id)), warn));
    }
    const orphans = reqs.filter((r) => !known.has(s(r.colId)));
    if (orphans.length) {
      // Requests outside any collection (Activity / unsaved) - keep them, they're user data.
      res.collections.push(convertThunderCollection({ colName: 'Thunder Uncollected' }, [], orphans.map((r) => ({ ...r, containerId: '' })), warn));
    }
  } else {
    res.skipped.push(`No Thunder Client data found in ${dir}`);
    return res;
  }
  // Activity = request history (not saved requests); report it rather than dropping it silently.
  const act = path.join(dir, 'thunderActivity.json');
  if (fs.existsSync(act)) {
    try {
      const hist = readJson(act);
      const n = Array.isArray(hist) ? hist.length : 0;
      if (n) warn(`thunderActivity.json: ${n} request(s) from Thunder Client's activity history were not imported (only saved collections are).`);
    } catch {
      /* unreadable history is not user data we promised to import */
    }
  }
  readEnvDir(dir, res);
  return res;
}

/** Likely Thunder Client data locations on this machine (existing ones only). */
export function thunderCandidateDirs(home: string, platform: NodeJS.Platform, appData?: string, workspaceDirs: string[] = []): string[] {
  const products = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf', 'Code - OSS'];
  const bases: string[] = [];
  if (platform === 'darwin') bases.push(path.join(home, 'Library', 'Application Support'));
  else if (platform === 'win32') bases.push(appData ?? path.join(home, 'AppData', 'Roaming'));
  else bases.push(path.join(home, '.config'));
  const out: string[] = [];
  for (const b of bases) {
    for (const p of products) out.push(path.join(b, p, 'User', 'globalStorage', 'rangav.vscode-thunder-client'));
  }
  for (const w of workspaceDirs) out.push(path.join(w, 'thunder-tests'));
  return out.filter((d) => isDir(d) && detectThunderLayout(d) !== 'none');
}
