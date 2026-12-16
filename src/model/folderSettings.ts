/**
 * Folder settings: an optional `_folder.json` in any folder of the requests
 * folder (the requests folder itself included) with headers and auth that the
 * requests below it inherit.
 *
 *   { "kind": "folder", "version": 1,
 *     "headers": [{ "name": "X-Tenant", "value": "{{tenant}}" }],
 *     "auth": { "type": "bearer", "token": "{{token}}" } }
 *
 * - Headers: every enabled folder header is added to each request below it,
 *   outer folders first. A header the request (or a closer folder) sets with
 *   the same name (any case) wins, even when that header is disabled, so a
 *   request can switch an inherited header off.
 * - Auth: only requests whose auth is { "type": "inherit" } use folder auth,
 *   from the closest folder that has one (a folder whose auth is missing or
 *   "inherit" passes the question up). No folder auth: no auth.
 * - Files outside the requests folder are never read (symlinks resolved).
 * - Both scanners ignore the file ("kind" is not "request").
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ApiRequest, FormatError, KeyValue, parseAuth, RequestAuth } from './schema';
import { isInside } from './safefs';

export const FOLDER_FILE = '_folder.json';

export interface FolderSettings {
  /** Folder path relative to the requests folder ('' for the root). */
  rel: string;
  headers: KeyValue[];
  auth?: RequestAuth;
}

export function parseFolderSettings(text: string, rel = ''): FolderSettings {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch (e) { throw new FormatError(`invalid JSON: ${(e as Error).message}`); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || (raw as Record<string, unknown>).kind !== 'folder') throw new FormatError('not a folder settings file (missing "kind": "folder")');
  const o = raw as Record<string, unknown>;
  const out: FolderSettings = { rel, headers: [] };
  if (o.headers !== undefined) {
    if (!Array.isArray(o.headers)) throw new FormatError('"headers" must be an array');
    for (const [i, h] of o.headers.entries()) {
      if (!h || typeof h !== 'object' || typeof (h as KeyValue).name !== 'string') throw new FormatError(`"headers[${i}]" must have a "name"`);
      const k = h as Record<string, unknown>;
      const kv: KeyValue = { name: String(k.name), value: typeof k.value === 'string' ? k.value : String(k.value ?? '') };
      if (k.enabled === false) kv.enabled = false;
      if (kv.name.trim()) out.headers.push(kv);
    }
  }
  if (o.auth !== undefined && o.auth !== null) out.auth = parseAuth(o.auth);
  return out;
}

const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };

/** Settings from the requests folder down to the folder holding `file` (outermost first). Bad files throw. */
export function folderChain(apiDir: string, file: string): FolderSettings[] {
  const api = real(apiDir);
  let dir = real(path.dirname(file));
  if (dir !== api && !isInside(api, dir)) return [];
  const dirs: string[] = [];
  for (;;) {
    dirs.unshift(dir);
    if (dir === api) break;
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const out: FolderSettings[] = [];
  for (const d of dirs) {
    const f = path.join(d, FOLDER_FILE);
    let st: fs.Stats;
    try { st = fs.lstatSync(f); } catch { continue; }
    if (!st.isFile()) continue; // symlinks and folders are ignored
    const rel = path.relative(api, d).split(path.sep).join('/');
    try { out.push(parseFolderSettings(fs.readFileSync(f, 'utf8'), rel)); } catch (e) { throw new FormatError(`${rel ? rel + '/' : ''}${FOLDER_FILE}: ${(e as Error).message}`); }
  }
  return out;
}

/** The request with inherited headers and auth applied (a copy; the file is unchanged). */
export function applyInherited(req: ApiRequest, chain: FolderSettings[]): ApiRequest {
  if (!chain.length) return req.auth.type === 'inherit' ? { ...req, auth: { type: 'none' } } : req;
  const lower = (n: string) => n.trim().toLowerCase();
  let inherited: KeyValue[] = [];
  for (const level of chain) {
    const names = new Set(level.headers.map((h) => lower(h.name)));
    inherited = [...inherited.filter((h) => !names.has(lower(h.name))), ...level.headers.filter((h) => h.enabled !== false)];
  }
  const own = new Set(req.headers.map((h) => lower(h.name)));
  const headers = [...inherited.filter((h) => !own.has(lower(h.name))).map((h) => ({ name: h.name, value: h.value })), ...req.headers];
  let auth = req.auth;
  if (auth.type === 'inherit') {
    auth = { type: 'none' };
    for (let i = chain.length - 1; i >= 0; i--) {
      const a = chain[i].auth;
      if (a && a.type !== 'inherit') { auth = a; break; }
    }
  }
  return { ...req, headers, auth };
}

/** Read a request and apply its folder settings. */
export function resolveInherited(req: ApiRequest, file: string, apiDir: string | undefined): ApiRequest {
  if (!apiDir) return applyInherited(req, []);
  return applyInherited(req, folderChain(apiDir, file));
}

/** Short description for the editor: "X-Tenant (from /), auth bearer (from users)". */
export function inheritedSummary(req: ApiRequest, chain: FolderSettings[]): { headers: { name: string; from: string }[]; auth?: { type: string; from: string } } {
  const lower = (n: string) => n.trim().toLowerCase();
  const own = new Set(req.headers.map((h) => lower(h.name)));
  const map = new Map<string, { name: string; from: string }>();
  for (const level of chain) for (const h of level.headers) {
    if (h.enabled === false) { map.delete(lower(h.name)); continue; }
    map.set(lower(h.name), { name: h.name, from: level.rel || '/' });
  }
  const headers = [...map.entries()].filter(([k]) => !own.has(k)).map(([, v]) => v);
  let auth: { type: string; from: string } | undefined;
  for (let i = chain.length - 1; i >= 0; i--) {
    const a = chain[i].auth;
    if (a && a.type !== 'inherit') { auth = { type: a.type, from: chain[i].rel || '/' }; break; }
  }
  return { headers, auth };
}
