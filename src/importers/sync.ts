/**
 * OpenAPI sync: re-import a spec into an existing collection without clobbering
 * edits (docs/OPENAPI_SYNC.md).
 *
 * Each imported request carries `origin` (operation key + a hash per synced
 * field as last imported). Per field, three-way:
 *   spec unchanged since base            -> keep the file (user edits stay)
 *   spec changed, file still at base     -> take the spec value
 *   spec changed, file edited too        -> keep the file, report a conflict
 *                                           (unless both are already equal)
 * New operations are added as new files. Operations gone from the spec are
 * only reported: sync never deletes or renames a file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ApiRequest, parseRequest, serializeRequest, slugify, uniqueName } from '../model/schema';
import { assertSafeTarget, safeWriteFile } from '../model/safefs';
import { fieldHashes, hashValue, SYNC_FIELDS, SyncField, syncFieldValues } from './origin';
import { ImportFolder, ImportResult } from './types';
import { appendDotenv, appendDotenvHints, scrubFolder, SecretSink } from './writer';

export interface SyncItem {
  op: string;
  name: string;
  /** Existing file, or the path a new file would get. */
  file: string;
  action: 'unchanged' | 'update' | 'conflict' | 'add';
  /** Fields taken from the spec. */
  updated: SyncField[];
  /** Fields changed in both the spec and the file; the file was kept. */
  conflicts: SyncField[];
}

export interface SyncPlan {
  collectionDir: string;
  items: SyncItem[];
  /** Files whose operation is no longer in the spec (never deleted). */
  removed: { op: string; file: string }[];
  /** Request files in the collection without an OpenAPI origin (left alone). */
  untracked: number;
  warnings: string[];
  /** .env files that got new keys (apply) or would (plan). */
  dotenvKeys: string[];
}

interface Tracked {
  file: string;
  req: ApiRequest;
}

const MAX_FILES = 20000;

function walk(dir: string, out: string[], warnings: string[], depth = 0): void {
  if (depth > 32 || out.length > MAX_FILES) return;
  let ents: fs.Dirent[];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isSymbolicLink()) continue; // never follow links out of the collection
    if (e.isDirectory()) walk(p, out, warnings, depth + 1);
    else if (e.isFile() && e.name.endsWith('.json')) out.push(p);
  }
}

function collectExisting(dir: string, warnings: string[]): { tracked: Tracked[]; untracked: number } {
  const files: string[] = [];
  walk(dir, files, warnings);
  const tracked: Tracked[] = [];
  let untracked = 0;
  for (const file of files.sort()) {
    let req: ApiRequest;
    try {
      req = parseRequest(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      if (path.basename(file) !== 'environments.json') warnings.push(`${path.relative(dir, file)}: not a request file (${(e as Error).message}); left alone.`);
      continue;
    }
    if (req.origin?.source === 'openapi') tracked.push({ file, req });
    else untracked++;
  }
  return { tracked, untracked };
}

interface Fresh {
  req: ApiRequest;
  /** Folder names below the collection root (tag folders). */
  folders: string[];
}

function flatten(f: ImportFolder, trail: string[], out: Fresh[]): void {
  for (const r of f.requests) out.push({ req: r, folders: trail });
  for (const c of f.folders) flatten(c, [...trail, c.name], out);
}

/** Tag folder: the existing subfolder with that slug, or a new one with it. */
const folderFor = (parent: string, name: string): string => path.join(parent, slugify(name));

function takenIn(dir: string, planned: Map<string, Set<string>>): Set<string> {
  let t = planned.get(dir);
  if (!t) {
    try {
      t = new Set(fs.readdirSync(dir).map((n) => n.toLowerCase()));
    } catch {
      t = new Set();
    }
    planned.set(dir, t);
  }
  return t;
}

/**
 * Compute (and with `apply`, perform) a sync of `result` (a fresh OpenAPI
 * conversion) into `collectionDir`. The input is not mutated.
 */
export function syncOpenApi(result: ImportResult, collectionDir: string, workspaceRoot: string, opts: { apply?: boolean } = {}): SyncPlan {
  result = structuredClone(result);
  const plan: SyncPlan = { collectionDir, items: [], removed: [], untracked: 0, warnings: [...result.warnings], dotenvKeys: [] };
  assertSafeTarget(workspaceRoot, path.join(collectionDir, 'x.json'));
  if (!fs.existsSync(collectionDir) || !fs.statSync(collectionDir).isDirectory()) throw new Error(`Collection folder not found: ${collectionDir}`);

  // Same secret handling as import: literal secrets become {{VARS}} in .env.
  const sink = new SecretSink('');
  for (const c of result.collections) scrubFolder(c, sink);

  const { tracked, untracked } = collectExisting(collectionDir, plan.warnings);
  plan.untracked = untracked;
  const byOp = new Map<string, Tracked>();
  const byId = new Map<string, Tracked>();
  for (const t of tracked) {
    const o = t.req.origin!;
    if (byOp.has(o.op)) plan.warnings.push(`${path.relative(collectionDir, t.file)}: same operation (${o.op}) as ${path.relative(collectionDir, byOp.get(o.op)!.file)}; only the first is synced.`);
    else byOp.set(o.op, t);
    if (o.operationId && !byId.has(o.operationId)) byId.set(o.operationId, t);
  }

  const fresh: Fresh[] = [];
  for (const c of result.collections) flatten(c, [], fresh);
  const used = new Set<Tracked>();
  const planned = new Map<string, Set<string>>();
  const writes: { file: string; text: string; create: boolean }[] = [];

  for (const { req: nw, folders } of fresh) {
    const o = nw.origin!;
    let t = byOp.get(o.op);
    if (t && used.has(t)) t = undefined;
    if (!t && o.operationId) {
      const c = byId.get(o.operationId);
      if (c && !used.has(c) && !fresh.some((f) => f.req.origin!.op === c.req.origin!.op)) t = c; // path or method changed
    }
    if (!t) {
      let dir = collectionDir;
      for (const f of folders) dir = folderFor(dir, f);
      const file = path.join(dir, uniqueName(slugify(nw.name), takenIn(dir, planned), '.json'));
      takenIn(dir, planned).add(path.basename(file).toLowerCase());
      nw.origin!.base = fieldHashes(nw);
      plan.items.push({ op: o.op, name: nw.name, file, action: 'add', updated: [], conflicts: [] });
      writes.push({ file, text: serializeRequest(nw), create: true });
      continue;
    }
    used.add(t);
    const cur = t.req;
    const base = cur.origin!.base ?? {};
    const curVals = syncFieldValues(cur);
    const nwVals = syncFieldValues(nw);
    const merged: ApiRequest = structuredClone(cur);
    const newBase: Record<string, string> = { ...base };
    const updated: SyncField[] = [];
    const conflicts: SyncField[] = [];
    for (const f of SYNC_FIELDS) {
      const hc = hashValue(curVals[f]);
      const hn = hashValue(nwVals[f]);
      const hb = base[f];
      if (hn === hb) continue; // spec did not change this field
      if (hc === hn) {
        newBase[f] = hn; // already equal; just advance the base
        continue;
      }
      if (hb !== undefined && hc === hb) {
        setField(merged, nw, f);
        newBase[f] = hn;
        updated.push(f);
      } else conflicts.push(f); // keep the file; base stays so it is reported again
    }
    merged.origin = { source: 'openapi', op: o.op, ...(o.operationId ? { operationId: o.operationId } : {}), base: newBase };
    const before = serializeRequest(cur);
    const after = serializeRequest(merged);
    const action = conflicts.length ? 'conflict' : updated.length ? 'update' : 'unchanged';
    plan.items.push({ op: o.op, name: cur.name, file: t.file, action, updated, conflicts });
    if (after !== before) writes.push({ file: t.file, text: after, create: false });
  }
  for (const t of tracked) if (!used.has(t) && byOp.get(t.req.origin!.op) === t) plan.removed.push({ op: t.req.origin!.op, file: t.file });

  const dot = path.join(workspaceRoot, '.env');
  if (sink.count) plan.dotenvKeys.push(...Object.keys(sink.vars));
  if (opts.apply) {
    for (const w of writes) {
      fs.mkdirSync(path.dirname(w.file), { recursive: true });
      safeWriteFile(workspaceRoot, w.file, w.text, w.create ? 'wx' : undefined);
    }
    if (sink.count) appendDotenv(dot, sink.vars, `Secrets extracted from requests synced from ${result.source}.\nKeep this file out of git.`, workspaceRoot);
    if (result.dotenvHints?.length) {
      const keys = [...new Set(result.dotenvHints)].filter((k) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k));
      appendDotenvHints(dot, keys, `Values needed by requests synced from ${result.source}.\nUncomment and fill in.\nKeep this file out of git.`, workspaceRoot);
    }
  }
  return plan;
}

function setField(target: ApiRequest, src: ApiRequest, f: SyncField): void {
  switch (f) {
    case 'method':
      target.method = src.method;
      break;
    case 'url':
      target.url = src.url;
      break;
    case 'params':
      target.params = structuredClone(src.params);
      break;
    case 'headers':
      target.headers = structuredClone(src.headers);
      break;
    case 'body':
      target.body = structuredClone(src.body);
      break;
    case 'auth':
      target.auth = structuredClone(src.auth);
      break;
    case 'docs':
      if (src.docs) target.docs = src.docs;
      else delete target.docs;
      break;
  }
}

export function formatSyncPlan(p: SyncPlan, applied: boolean): string {
  const rel = (f: string) => path.relative(p.collectionDir, f);
  const by = (a: SyncItem['action']) => p.items.filter((i) => i.action === a);
  const lines: string[] = [];
  const verb = applied ? '' : 'would be ';
  lines.push(`OpenAPI sync into ${p.collectionDir}${applied ? '' : ' (preview, nothing written)'}`);
  lines.push(`  ${by('update').length} ${verb}updated, ${by('add').length} ${verb}added, ${by('conflict').length} with conflicts, ${by('unchanged').length} unchanged, ${p.removed.length} no longer in the spec, ${p.untracked} not from OpenAPI (left alone).`);
  for (const i of by('update')) lines.push(`  updated   ${rel(i.file)}: ${i.updated.join(', ')}`);
  for (const i of by('add')) lines.push(`  added     ${rel(i.file)} (${i.op})`);
  for (const i of by('conflict')) lines.push(`  CONFLICT  ${rel(i.file)}: ${i.conflicts.join(', ')} changed in both the spec and the file; your version was kept${i.updated.length ? ` (updated: ${i.updated.join(', ')})` : ''}.`);
  for (const r of p.removed) lines.push(`  removed?  ${rel(r.file)} (${r.op}) is not in the spec any more; the file was kept.`);
  if (p.dotenvKeys.length) lines.push(`  Secrets moved to .env: ${p.dotenvKeys.join(', ')}`);
  for (const w of p.warnings) lines.push(`  warning: ${w}`);
  return lines.join('\n');
}
