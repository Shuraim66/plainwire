/**
 * Bruno collection import: a folder with bruno.json, .bru request files in
 * sub-folders, and environments/*.bru. Only reads files inside the chosen
 * folder (symlinks are not followed), at most MAX_BRU_FILES files.
 *
 * Converted: meta name/seq, method + URL, params:query, headers, auth
 * (basic, bearer, digest), bodies (json, text, xml, form-urlencoded,
 * multipart-form, graphql + vars), docs, environments (vars; vars:secret names
 * become .env entries with empty values since Bruno never stores them in the
 * file). Disabled rows (~name) stay disabled.
 *
 * Not converted (reported): scripts (bru.* API), tests, vars:pre-request /
 * post-response, assertions, oauth2/awsv4/ntlm auth, collection/folder-level
 * auth and headers (folder.bru / collection.bru).
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { FormField, HTTP_METHODS, HttpMethod, KeyValue, newRequest, ApiRequest } from '../model/schema';
import { emptyResult, ImportFolder, ImportResult, fileImportNote } from './types';
import type { VarMap } from '../model/variables';

export const MAX_BRU_FILES = 5000;

export function isBrunoDir(dir: string): boolean {
  try { return fs.statSync(path.join(dir, 'bruno.json')).isFile(); } catch { return false; }
}

type Block = { name: string; text?: string; dict?: { key: string; value: string; enabled: boolean }[]; list?: string[] };

const TEXT_BLOCK = /^(body(:(json|text|xml|graphql|graphql:vars|sparql))?|script:.*|tests|docs)$/;

/** Parse .bru text into blocks. Dictionary blocks: "key: value" lines; text blocks: raw body (2-space indent removed). */
export function parseBru(text: string): Block[] {
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const out: Block[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^([A-Za-z][\w:-]*)\s*([{[])\s*$/.exec(lines[i]);
    if (!m) continue;
    const name = m[1];
    const close = m[2] === '{' ? '}' : ']';
    const body: string[] = [];
    let j = i + 1;
    for (; j < lines.length && lines[j] !== close; j++) body.push(lines[j]);
    i = j;
    if (close === ']') { out.push({ name, list: body.map((l) => l.trim().replace(/,$/, '')).filter(Boolean) }); continue; }
    if (TEXT_BLOCK.test(name)) { out.push({ name, text: body.map((l) => (l.startsWith('  ') ? l.slice(2) : l)).join('\n').replace(/\n+$/, '') }); continue; }
    const dict: Block['dict'] = [];
    for (const l of body) {
      const t = l.trim();
      if (!t) continue;
      const k = /^(~?)([^:]+?):\s?(.*)$/.exec(t);
      if (k) dict.push({ key: k[2].trim(), value: k[3], enabled: k[1] !== '~' });
    }
    out.push({ name, dict });
  }
  return out;
}

const get = (blocks: Block[], name: string) => blocks.find((b) => b.name === name);
const dictVal = (b: Block | undefined, key: string) => b?.dict?.find((d) => d.key === key)?.value ?? '';
const kvs = (b: Block | undefined): KeyValue[] => (b?.dict ?? []).map((d) => (d.enabled ? { name: d.key, value: d.value } : { name: d.key, value: d.value, enabled: false }));

export function convertBru(text: string, fallbackName: string, warn: (m: string) => void): { req?: ApiRequest; seq?: number; skip?: string } {
  const blocks = parseBru(text);
  const meta = get(blocks, 'meta');
  const name = dictVal(meta, 'name') || fallbackName;
  const type = dictVal(meta, 'type') || 'http';
  if (type !== 'http' && type !== 'graphql') return { skip: `"${name}": Bruno ${type} request not imported.` };
  const mb = blocks.find((b) => (HTTP_METHODS as readonly string[]).includes(b.name.toUpperCase()) && b.dict);
  if (!mb) return { skip: `"${name}": no method block; not a request.` };
  const req = newRequest(name, mb.name.toUpperCase() as HttpMethod, dictVal(mb, 'url'));
  // Query params are also in the URL in Bruno; keep the URL without them and use the params list.
  const qp = get(blocks, 'params:query');
  if (qp?.dict?.length) { req.url = req.url.replace(/\?.*$/, ''); req.params = kvs(qp); }
  const pp = get(blocks, 'params:path');
  if (pp?.dict?.length) {
    // Bruno /:id path params -> /{{id}} with the value in pathParams (Plainwire path parameters).
    req.pathParams = kvs(pp);
    req.url = req.url.replace(/\/:([A-Za-z_][\w-]*)/g, '/{{$1}}');
  }
  req.headers = kvs(get(blocks, 'headers'));
  const authMode = dictVal(mb, 'auth');
  if (authMode === 'basic' || authMode === 'digest') {
    const a = get(blocks, `auth:${authMode}`);
    req.auth = { type: authMode, username: dictVal(a, 'username'), password: dictVal(a, 'password') };
  } else if (authMode === 'bearer') req.auth = { type: 'bearer', token: dictVal(get(blocks, 'auth:bearer'), 'token') };
  else if (authMode === 'apikey') {
    const a = get(blocks, 'auth:apikey');
    const kv = { name: dictVal(a, 'key') || 'X-API-Key', value: dictVal(a, 'value') };
    if (dictVal(a, 'placement') === 'queryparams') req.params.push(kv); else req.headers.push(kv);
  } else if (authMode && authMode !== 'none' && authMode !== 'inherit') warn(`"${name}": ${authMode} auth not imported; set it up in the Auth tab.`);
  else if (authMode === 'inherit') warn(`"${name}": auth is inherited from the Bruno folder/collection; not imported, set it on the request.`);
  const bodyMode = dictVal(mb, 'body');
  const tb = (n: string) => get(blocks, n)?.text ?? '';
  switch (bodyMode) {
    case 'json': req.body = { type: 'json', content: tb('body:json') }; break;
    case 'text': req.body = { type: 'text', content: tb('body:text') }; break;
    case 'xml': req.body = { type: 'xml', content: tb('body:xml') }; break;
    case 'formUrlEncoded': req.body = { type: 'form-urlencoded', form: kvs(get(blocks, 'body:form-urlencoded')) }; break;
    case 'multipartForm': {
      const form: FormField[] = [];
      const paths: string[] = [];
      for (const f of kvs(get(blocks, 'body:multipart-form'))) {
        const fm = /^@file\((.*)\)$/.exec(f.value.trim());
        if (fm) { for (const p of fm[1].split('|').filter(Boolean)) { form.push({ ...f, value: p, type: 'file' }); paths.push(p); } } else form.push(f);
      }
      if (paths.length) warn(fileImportNote(name, paths));
      req.body = { type: 'form-data', form };
      break;
    }
    case 'graphql': req.body = { type: 'graphql', content: tb('body:graphql'), variables: tb('body:graphql:vars') }; break;
    case '': case 'none': break;
    default: warn(`"${name}": body type ${bodyMode} not imported.`);
  }
  const docs = tb('docs').trim();
  if (docs) req.docs = docs;
  const notes = blocks.filter((b) => /^(script:|tests$|vars:|assert$)/.test(b.name) && ((b.text ?? '').trim() || b.dict?.length)).map((b) => b.name);
  if (notes.length) warn(`"${name}": Bruno ${notes.join(', ')} not converted (bru.* API / Bruno-only features); use captures, expect or pw.* scripts.`);
  const seq = Number(dictVal(meta, 'seq'));
  return { req, seq: Number.isFinite(seq) && seq > 0 ? seq : undefined };
}

export function importBrunoDir(dir: string): ImportResult {
  const out = emptyResult(dir);
  const warn = (m: string) => out.warnings.push(m);
  let cfgName = path.basename(dir);
  try { const j = JSON.parse(fs.readFileSync(path.join(dir, 'bruno.json'), 'utf8')); if (typeof j.name === 'string' && j.name) cfgName = j.name; } catch { warn('bruno.json could not be read; using the folder name.'); }
  let files = 0;
  const walk = (d: string, into: ImportFolder) => {
    let ents: fs.Dirent[];
    try { ents = fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { return; }
    const reqs: { req: ApiRequest; seq: number }[] = [];
    for (const e of ents) {
      if (e.isSymbolicLink()) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (d === dir && e.name === 'environments') continue;
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        const f: ImportFolder = { name: e.name, folders: [], requests: [] };
        walk(p, f);
        if (f.requests.length || f.folders.length) into.folders.push(f);
      } else if (e.isFile() && e.name.endsWith('.bru')) {
        if (e.name === 'folder.bru' || e.name === 'collection.bru') {
          const blocks = parseBru(fs.readFileSync(p, 'utf8'));
          if (blocks.some((b) => b.name.startsWith('auth') || b.name === 'headers' || b.name.startsWith('script') || b.name.startsWith('vars'))) warn(`${path.relative(dir, p)}: folder/collection-level auth, headers, scripts or vars are not imported.`);
          continue;
        }
        if (++files > MAX_BRU_FILES) continue;
        const r = convertBru(fs.readFileSync(p, 'utf8'), e.name.replace(/\.bru$/, ''), warn);
        if (r.skip) out.skipped.push(r.skip);
        if (r.req) reqs.push({ req: r.req, seq: r.seq ?? Number.MAX_SAFE_INTEGER });
      }
    }
    reqs.sort((a, b) => a.seq - b.seq).forEach((x, i) => { x.req.seq = i + 1; into.requests.push(x.req); });
  };
  const root: ImportFolder = { name: cfgName, folders: [], requests: [] };
  walk(dir, root);
  if (files > MAX_BRU_FILES) warn(`Only the first ${MAX_BRU_FILES} .bru files were imported.`);
  if (root.requests.length || root.folders.length) out.collections.push(root);
  const envDir = path.join(dir, 'environments');
  let envFiles: string[] = [];
  try { envFiles = fs.readdirSync(envDir).filter((n) => n.endsWith('.bru')).sort(); } catch { /* none */ }
  for (const n of envFiles) {
    const p = path.join(envDir, n);
    try { if (fs.lstatSync(p).isSymbolicLink()) continue; } catch { continue; }
    const blocks = parseBru(fs.readFileSync(p, 'utf8'));
    const vars: VarMap = {};
    for (const d of get(blocks, 'vars')?.dict ?? []) if (d.enabled) vars[d.key] = d.value;
    const secretNames = get(blocks, 'vars:secret')?.list ?? [];
    const e = { name: n.replace(/\.bru$/, ''), vars, unreadable: secretNames.filter((k) => !(k in vars)), secretKeys: secretNames };
    out.environments.push(e);
  }
  return out;
}
