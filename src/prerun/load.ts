/** Loads pre-run requests by path, confined to the requests folder (symlinks resolved). */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { readRequest } from '../model/store';
import { isInside } from '../model/safefs';
import type { ApiRequest } from '../model/schema';
import { resolveInherited } from '../model/folderSettings';

export function preRunLoader(apiDir: string): (rel: string) => ApiRequest {
  return (rel: string) => {
    const real = (p: string) => { try { return fs.realpathSync(p); } catch { return path.resolve(p); } };
    const api = real(apiDir);
    const f = real(path.resolve(api, rel));
    if (!isInside(api, f)) throw new Error('the path is outside the requests folder');
    if (path.basename(f) === 'environments.json' || !f.endsWith('.json')) throw new Error('not a request .json file');
    if (!fs.existsSync(f)) throw new Error('file not found');
    return resolveInherited(readRequest(f), f, apiDir);
  };
}
