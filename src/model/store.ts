/**
 * File-backed store for the requests folder (default `plainwire/`). Uses node:fs only (no vscode
 * import) so it is unit-testable. Every write is a plain JSON file.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ApiRequest, FormatError, newRequest, normalizeRequest, serializeRequest, slugify, uniqueName } from './schema';

export interface RequestNode {
  type: 'request';
  name: string;
  method: string;
  file: string; // absolute path
  seq?: number;
  error?: string;
}

export interface FolderNode {
  type: 'folder';
  name: string;
  dir: string; // absolute path
  folders: FolderNode[];
  requests: RequestNode[];
}

const IGNORED_DIRS = new Set(['node_modules', '.git']);

export function scanFolder(dir: string, name = path.basename(dir)): FolderNode {
  const node: FolderNode = { type: 'folder', name, dir, folders: [], requests: [] };
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return node;
  }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (IGNORED_DIRS.has(e.name)) continue;
      node.folders.push(scanFolder(full));
    } else if (e.isFile() && e.name.endsWith('.json')) {
      const r = readRequestNode(full);
      if (r) node.requests.push(r);
    }
  }
  node.folders.sort((a, b) => a.name.localeCompare(b.name));
  node.requests.sort((a, b) => (a.seq ?? Infinity) - (b.seq ?? Infinity) || a.name.localeCompare(b.name));
  return node;
}

function readRequestNode(file: string): RequestNode | undefined {
  let text: string;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    return { type: 'request', name: path.basename(file, '.json'), method: '?', file, error: `invalid JSON: ${(e as Error).message}` };
  }
  // Other JSON files (not ours) are ignored silently.
  if (typeof raw !== 'object' || raw === null || !('kind' in raw)) return undefined;
  const kind = (raw as Record<string, unknown>).kind;
  if (kind !== 'request') return undefined;
  try {
    const req = normalizeRequest(raw);
    return { type: 'request', name: req.name, method: req.protocol === 'websocket' ? 'WS' : req.protocol === 'sse' ? 'SSE' : req.protocol === 'grpc' ? 'GRPC' : req.protocol === 'socketio' ? 'SIO' : req.method, file, seq: req.seq };
  } catch (e) {
    return { type: 'request', name: path.basename(file, '.json'), method: '?', file, error: (e as Error).message };
  }
}

export function readRequest(file: string): ApiRequest {
  const text = fs.readFileSync(file, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (e) {
    throw new FormatError(`invalid JSON in ${file}: ${(e as Error).message}`);
  }
  return normalizeRequest(raw);
}

export function writeRequest(file: string, req: ApiRequest): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Never write through a symlink planted in a shared repo.
  let st: fs.Stats | undefined;
  try {
    st = fs.lstatSync(file);
  } catch {
    st = undefined;
  }
  if (st?.isSymbolicLink()) throw new Error(`Refusing to write through a symbolic link: ${path.basename(file)}`);
  fs.writeFileSync(file, serializeRequest(req), 'utf8');
}

function takenNames(dir: string): Set<string> {
  try {
    return new Set(fs.readdirSync(dir).map((n) => n.toLowerCase()));
  } catch {
    return new Set();
  }
}

/** Create a new request file in `dir`. Never overwrites. Returns its path. */
export function createRequestFile(dir: string, name: string, req?: ApiRequest): string {
  fs.mkdirSync(dir, { recursive: true });
  const fileName = uniqueName(slugify(name), takenNames(dir), '.json');
  const file = path.join(dir, fileName);
  const r = req ?? newRequest(name);
  r.name = name;
  fs.writeFileSync(file, serializeRequest(r), { encoding: 'utf8', flag: 'wx' });
  return file;
}

export function createFolder(parent: string, name: string): string {
  const dirName = uniqueName(slugify(name), takenNames(parent));
  const dir = path.join(parent, dirName);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

/** Rename a request: updates its `name` and renames the file to match. */
export function renameRequestFile(file: string, newName: string): string {
  const req = readRequest(file);
  req.name = newName;
  const dir = path.dirname(file);
  const taken = takenNames(dir);
  taken.delete(path.basename(file).toLowerCase());
  const target = path.join(dir, uniqueName(slugify(newName), taken, '.json'));
  writeRequest(file, req);
  if (target !== file) fs.renameSync(file, target);
  return target;
}

export function renameFolder(dir: string, newName: string): string {
  const parent = path.dirname(dir);
  const taken = takenNames(parent);
  taken.delete(path.basename(dir).toLowerCase());
  const target = path.join(parent, uniqueName(slugify(newName), taken));
  if (target !== dir) fs.renameSync(dir, target);
  return target;
}

/** Collect requests of a folder recursively, in display order. */
export function flattenRequests(folder: FolderNode): RequestNode[] {
  const out: RequestNode[] = [...folder.requests];
  for (const f of folder.folders) out.push(...flattenRequests(f));
  return out;
}
