import * as fs from 'node:fs';
import * as path from 'node:path';
import { isInside } from '../model/safefs';

/**
 * Request tabs survive a window reload: the webview keeps { file } (workspace-
 * relative) in its state; on restore the path is accepted only if it resolves
 * to an existing .json file inside the requests folder (real paths, so a
 * symlink cannot point a restored tab outside it). No vscode import.
 */
export function restoreTarget(state: unknown, root: string | undefined, apiDir: string | undefined): string | undefined {
  if (!root || !apiDir || typeof state !== 'object' || state === null) return undefined;
  const rel = (state as { file?: unknown }).file;
  if (typeof rel !== 'string' || !rel || !rel.endsWith('.json')) return undefined;
  const abs = path.resolve(root, rel);
  try {
    if (!fs.statSync(abs).isFile()) return undefined;
    if (!isInside(fs.realpathSync(apiDir), fs.realpathSync(abs))) return undefined;
  } catch {
    return undefined;
  }
  return abs;
}
