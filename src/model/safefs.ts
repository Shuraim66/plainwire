/**
 * Guarded file writes. A shared repo can contain symlinks (git creates them on
 * Linux/macOS), so a committed `.env -> ~/.bashrc` must never be written
 * through. Every write we do into the workspace goes through here.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export class UnsafePathError extends Error {}

function realOrSelf(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    return path.resolve(p);
  }
}

/** True if `child` is `root` or inside it (lexically). */
export function isInside(root: string, child: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Throws unless `file` is inside `root`, no existing component between root
 * and file is a symlink, and the real path of its parent stays inside root.
 */
export function assertSafeTarget(root: string, file: string): void {
  const absRoot = path.resolve(root);
  const abs = path.resolve(file);
  if (abs.includes('\0')) throw new UnsafePathError(`Refusing to write ${file}: invalid path`);
  if (!isInside(absRoot, abs) || abs === absRoot) throw new UnsafePathError(`Refusing to write outside the workspace: ${file}`);
  let cur = abs;
  while (cur !== absRoot) {
    let st: fs.Stats | undefined;
    try {
      st = fs.lstatSync(cur);
    } catch {
      st = undefined;
    }
    if (st?.isSymbolicLink()) throw new UnsafePathError(`Refusing to write through a symbolic link: ${path.relative(absRoot, cur)}`);
    cur = path.dirname(cur);
  }
  const realRoot = realOrSelf(absRoot);
  let parent = path.dirname(abs);
  while (!fs.existsSync(parent) && parent !== absRoot) parent = path.dirname(parent);
  if (!isInside(realRoot, realOrSelf(parent))) throw new UnsafePathError(`Refusing to write outside the workspace: ${file}`);
}

export function safeWriteFile(root: string, file: string, data: string, flag?: 'wx'): void {
  assertSafeTarget(root, file);
  fs.writeFileSync(file, data, { encoding: 'utf8', flag: flag ?? 'w' });
}

export function safeMkdir(root: string, dir: string): void {
  assertSafeTarget(root, path.join(dir, '.probe'));
  fs.mkdirSync(dir, { recursive: true });
}
