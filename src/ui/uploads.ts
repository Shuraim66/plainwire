import * as vscode from 'vscode';
import type { ApiRequest } from '../model/schema';
import type { VarMap } from '../model/variables';
import { FileReader, locateUpload, makeFileReader, uploadPaths } from '../http/files';

/**
 * File reader for a send or run. Files outside the workspace folder need an
 * explicit modal confirmation listing each path (a shared request file must
 * not silently upload ~/.ssh/id_rsa). Returns undefined when the user cancels.
 * Contents are never shown or logged.
 */
export async function uploadReader(root: string | undefined, requests: { name: string; request: ApiRequest }[], maps: VarMap[]): Promise<FileReader | undefined> {
  if (!root) return () => { throw new Error('File upload: open a workspace folder first (upload paths are relative to it).'); };
  const outside = new Map<string, string>();
  for (const r of requests) {
    for (const p of uploadPaths(r.request, maps)) {
      const loc = locateUpload(root, p);
      if (!loc.inside) outside.set(loc.abs, r.name);
    }
  }
  if (outside.size) {
    const list = [...outside].slice(0, 10).map(([abs, name]) => `${abs}  (${name})`).join('\n');
    const more = outside.size > 10 ? `\n...and ${outside.size - 10} more` : '';
    const choice = await vscode.window.showWarningMessage(
      `Upload ${outside.size === 1 ? 'a file' : `${outside.size} files`} from outside the workspace folder?`,
      { modal: true, detail: `${list}${more}\n\nOnly continue if you chose these files yourself. Request files from a shared repository should only reference files inside the workspace.` },
      'Upload',
    );
    if (choice !== 'Upload') return undefined;
  }
  const allowed = new Set(outside.keys());
  return makeFileReader(root, (abs) => allowed.has(abs));
}
