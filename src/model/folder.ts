/**
 * Requests folder resolution and legacy `api/` detection. Pure node:fs so it
 * is unit-testable without vscode.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export const DEFAULT_REQUESTS_FOLDER = 'plainwire';
export const LEGACY_REQUESTS_FOLDER = 'api';

/**
 * Pick the configured folder: `plainwire.requestsFolder` when set, else the
 * deprecated `plainwire.folder` when set, else `plainwire`.
 */
export function pickFolderSetting(requestsFolder: string | undefined, legacyFolder: string | undefined): string {
  const a = requestsFolder?.trim();
  if (a) return a;
  const b = legacyFolder?.trim();
  if (b) return b;
  return DEFAULT_REQUESTS_FOLDER;
}

function looksLikePlainwireFile(file: string): boolean {
  try {
    if (fs.statSync(file).size > 1024 * 1024) return false;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
    return raw?.kind === 'request' || raw?.kind === 'environments';
  } catch {
    return false;
  }
}

/** True when `dir` holds at least one Plainwire request or environments file (depth-limited). */
export function hasPlainwireFiles(dir: string, depth = 4): boolean {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isFile() && e.name.endsWith('.json') && looksLikePlainwireFile(p)) return true;
  }
  if (depth <= 0) return false;
  for (const e of entries) {
    if (e.isDirectory() && !e.name.startsWith('.') && hasPlainwireFiles(path.join(dir, e.name), depth - 1)) return true;
  }
  return false;
}

/**
 * Should we offer to migrate `<root>/api` to `<root>/<target>`? Only when the
 * target does not exist yet and api/ holds Plainwire files.
 */
export function shouldOfferMigration(root: string, target: string): boolean {
  if (path.resolve(root, target) === path.resolve(root, LEGACY_REQUESTS_FOLDER)) return false;
  if (fs.existsSync(path.resolve(root, target))) return false;
  return hasPlainwireFiles(path.resolve(root, LEGACY_REQUESTS_FOLDER));
}

/** Non-destructive move: rename api/ to target. Refuses if target exists. */
export function migrateLegacyFolder(root: string, target: string): void {
  const from = path.resolve(root, LEGACY_REQUESTS_FOLDER);
  const to = path.resolve(root, target);
  if (fs.existsSync(to)) throw new Error(`${target}/ already exists; not overwriting`);
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.renameSync(from, to);
}
