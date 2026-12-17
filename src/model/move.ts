/**
 * Moving requests and folders inside the requests folder (tree drag and drop).
 * Pure node:fs, no vscode import, so it is unit-testable.
 *
 * - A request keeps its file name, a folder keeps its directory name.
 * - A folder cannot move into itself or into one of its descendants.
 * - Sources and target must be inside the requests folder; the requests
 *   folder itself cannot be moved.
 * - A name that is already taken in the target (any case) is a conflict: the
 *   caller asks, then calls executeMove with overwrite = true to replace it.
 * - Folder settings (_folder.json) are resolved from a file's location at send
 *   time, so a moved request inherits from its new folders automatically.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { isInside } from './safefs';

export interface MoveSource {
  type: 'request' | 'folder';
  /** Request file or folder directory. */
  path: string;
}

export interface MoveItem extends MoveSource {
  dest: string;
  /** An existing entry at dest (same name, any case) that would be replaced. */
  conflict?: string;
}

export interface MovePlan {
  items: MoveItem[];
  /** Sources skipped with the reason (already there, into itself, outside). */
  skipped: { path: string; reason: string }[];
}

const same = (a: string, b: string) => path.resolve(a) === path.resolve(b);

function existingCaseInsensitive(dir: string, name: string): string | undefined {
  try {
    const hit = fs.readdirSync(dir).find((n) => n.toLowerCase() === name.toLowerCase());
    return hit === undefined ? undefined : path.join(dir, hit);
  } catch {
    return undefined;
  }
}

export function planMove(sources: MoveSource[], targetDir: string, apiDir: string): MovePlan {
  const plan: MovePlan = { items: [], skipped: [] };
  const target = path.resolve(targetDir);
  const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
  if (!isInside(apiDir, target) || !isInside(real(apiDir), real(target))) {
    for (const s of sources) plan.skipped.push({ path: s.path, reason: 'target is outside the requests folder' });
    return plan;
  }
  // A source inside another selected folder moves with that folder.
  const folders = sources.filter((s) => s.type === 'folder').map((s) => path.resolve(s.path));
  const seen = new Set<string>();
  for (const s of sources) {
    const src = path.resolve(s.path);
    if (seen.has(src)) continue;
    seen.add(src);
    if (folders.some((f) => f !== src && isInside(f, src))) continue;
    if (!isInside(apiDir, src) || same(src, apiDir)) {
      plan.skipped.push({ path: src, reason: same(src, apiDir) ? 'the requests folder cannot be moved' : 'outside the requests folder' });
      continue;
    }
    if (s.type === 'folder' && isInside(src, target)) {
      plan.skipped.push({ path: src, reason: same(src, target) ? 'a folder cannot be moved into itself' : 'a folder cannot be moved into one of its own subfolders' });
      continue;
    }
    if (same(path.dirname(src), target)) {
      plan.skipped.push({ path: src, reason: 'already in that folder' });
      continue;
    }
    const name = path.basename(src);
    const dest = path.join(target, name);
    const item: MoveItem = { type: s.type, path: src, dest };
    const hit = existingCaseInsensitive(target, name);
    if (hit) {
      const hitDir = fs.statSync(hit).isDirectory();
      if (hitDir !== (s.type === 'folder')) {
        plan.skipped.push({ path: src, reason: `a ${hitDir ? 'folder' : 'file'} named "${path.basename(hit)}" is already there` });
        continue;
      }
      item.conflict = hit;
    }
    plan.items.push(item);
  }
  return plan;
}

export interface MoveResult {
  /** Old path -> new path for every moved item (requests and folders). */
  moved: { from: string; to: string; type: 'request' | 'folder' }[];
  /** Entries that were replaced (overwrite). */
  replaced: string[];
  /** Items not moved: conflict without overwrite, or an error. */
  failed: { path: string; reason: string }[];
}

/**
 * Run a plan. Items with a conflict are skipped unless `overwrite` is true;
 * then the existing entry is removed first (`remove`, default fs.rmSync).
 * Replacing a folder with a request (or the reverse) is refused.
 */
export function executeMove(plan: MovePlan, overwrite: boolean, remove: (p: string) => void = (p) => fs.rmSync(p, { recursive: true, force: true })): MoveResult {
  const res: MoveResult = { moved: [], replaced: [], failed: [] };
  for (const it of plan.items) {
    try {
      if (!fs.existsSync(it.path)) throw new Error('no longer exists');
      if (it.conflict && fs.existsSync(it.conflict)) {
        if (!overwrite) { res.failed.push({ path: it.path, reason: `"${path.basename(it.conflict)}" already exists in the target folder` }); continue; }
        const isDir = fs.statSync(it.conflict).isDirectory();
        if (isDir !== (it.type === 'folder')) throw new Error(`cannot replace a ${isDir ? 'folder' : 'file'} with a ${it.type === 'folder' ? 'folder' : 'request'}`);
        remove(it.conflict);
        res.replaced.push(it.conflict);
      }
      fs.renameSync(it.path, it.dest);
      res.moved.push({ from: it.path, to: it.dest, type: it.type });
    } catch (e) {
      res.failed.push({ path: it.path, reason: (e as Error).message });
    }
  }
  return res;
}

/** New location of `file` after `from` moved to `to` (file or folder move), else undefined. */
export function movedPath(file: string, from: string, to: string): string | undefined {
  if (same(file, from)) return to;
  if (!isInside(from, file)) return undefined;
  return path.join(to, path.relative(from, file));
}
