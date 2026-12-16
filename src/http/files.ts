/**
 * File uploads (form-data file fields and binary bodies). Paths come from
 * request files, which may come from a cloned repository, so reading is
 * restricted: relative paths resolve against the workspace root; a file
 * whose real path (symlinks resolved) is outside the root is only read when
 * the caller explicitly allows it (editor: modal confirm; CLI: flag).
 * File contents are never logged, stored or shown.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import type { ApiRequest } from '../model/schema';
import { substitute, VarMap } from '../model/variables';

/** Upper bound per file, protects the extension host (everything is read into memory). */
export const MAX_UPLOAD_BYTES = 100 * 1024 * 1024;

export interface FileData {
  data: Uint8Array;
  /** Base name used as the default multipart filename. */
  baseName: string;
}

/** Reads an upload by its (variable-substituted) path. Throws with a user-facing message. */
export type FileReader = (p: string) => FileData;

const TYPES: Record<string, string> = {
  '.json': 'application/json', '.xml': 'application/xml', '.txt': 'text/plain', '.csv': 'text/csv', '.html': 'text/html', '.htm': 'text/html',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.pdf': 'application/pdf', '.zip': 'application/zip', '.gz': 'application/gzip', '.tar': 'application/x-tar',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.js': 'text/javascript', '.css': 'text/css', '.md': 'text/markdown', '.yaml': 'application/yaml', '.yml': 'application/yaml',
};

/** Content-Type guessed from the file extension (mirrored in cli/internal/build/files.go). */
export function guessContentType(name: string): string {
  return TYPES[path.extname(name).toLowerCase()] ?? 'application/octet-stream';
}

/** Every file path the request would upload, with {{vars}} substituted. */
export function uploadPaths(req: ApiRequest, maps: VarMap[]): string[] {
  const sub = (s: string) => substitute(s, ...maps).text.trim();
  if (req.body.type === 'binary') return req.body.file?.trim() ? [sub(req.body.file)] : [];
  if (req.body.type !== 'form-data') return [];
  return (req.body.form ?? []).filter((f) => f.type === 'file' && f.enabled !== false && f.name.trim() && f.value.trim()).map((f) => sub(f.value));
}

/** Client certificate / CA paths from settings.clientCert, {{vars}} substituted. Read, never uploaded. */
export function clientCertPaths(req: ApiRequest, maps: VarMap[]): string[] {
  const cc = req.settings?.clientCert;
  if (!cc) return [];
  return (['cert', 'key', 'pfx', 'ca'] as const).filter((k) => cc[k]?.trim()).map((k) => substitute(cc[k] as string, ...maps).text.trim());
}

export function isInside(root: string, p: string): boolean {
  const rel = path.relative(root, p);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** Absolute path for an upload and whether its real location is inside root. Does not read the file. */
export function locateUpload(root: string, p: string): { abs: string; inside: boolean } {
  const abs = path.resolve(root, p);
  let real = abs;
  let realRoot = root;
  try { realRoot = fs.realpathSync(root); } catch { /* keep */ }
  try { real = fs.realpathSync(abs); } catch { /* missing: reported when read */ }
  return { abs, inside: isInside(realRoot, real) };
}

/** Workspace-relative form of an absolute path for storing in a request file, else the absolute path. */
export function storablePath(root: string | undefined, abs: string): string {
  if (root && isInside(root, abs)) return path.relative(root, abs).split(path.sep).join('/');
  return abs;
}

/**
 * Reader for uploads under `root`. `allowOutside(abs)` decides about files
 * outside root (default: refuse).
 */
export function makeFileReader(root: string, allowOutside: (abs: string) => boolean = () => false): FileReader {
  return (p: string) => {
    if (!p) throw new Error('File upload: no file chosen.');
    const { abs, inside } = locateUpload(root, p);
    if (!inside && !allowOutside(abs)) {
      throw new Error(`File upload: ${p} is outside the workspace folder; not read (a shared request file must not upload files from elsewhere on your machine).`);
    }
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      throw new Error(`File upload: ${p} not found (relative paths start at the workspace folder).`);
    }
    if (!st.isFile()) throw new Error(`File upload: ${p} is not a regular file.`);
    if (st.size > MAX_UPLOAD_BYTES) throw new Error(`File upload: ${p} is larger than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
    return { data: new Uint8Array(fs.readFileSync(abs)), baseName: path.basename(abs) };
  };
}
