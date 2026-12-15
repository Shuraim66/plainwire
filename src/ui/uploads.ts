import * as vscode from 'vscode';
import type { ApiRequest } from '../model/schema';
import type { VarMap } from '../model/variables';
import { clientCertPaths, FileReader, locateUpload, makeFileReader, uploadPaths } from '../http/files';

/**
 * File reader for a send or run. Files outside the workspace folder need an
 * explicit modal confirmation listing each path (a shared request file must
 * not silently upload ~/.ssh/id_rsa). Returns undefined when the user cancels.
 * Contents are never shown or logged.
 */
export async function uploadReader(root: string | undefined, requests: { name: string; request: ApiRequest }[], maps: VarMap[]): Promise<FileReader | undefined> {
  if (!root) return () => { throw new Error('File upload: open a workspace folder first (upload paths are relative to it).'); };
  const outside = new Map<string, string>();
  let certs = 0;
  for (const r of requests) {
    for (const p of uploadPaths(r.request, maps)) {
      const loc = locateUpload(root, p);
      if (!loc.inside) outside.set(loc.abs, r.name);
    }
    for (const p of clientCertPaths(r.request, maps)) {
      const loc = locateUpload(root, p);
      if (!loc.inside && !outside.has(loc.abs)) { outside.set(loc.abs, `${r.name}, client certificate`); certs++; }
    }
  }
  if (outside.size) {
    const list = [...outside].slice(0, 10).map(([abs, name]) => `${abs}  (${name})`).join('\n');
    const more = outside.size > 10 ? `\n...and ${outside.size - 10} more` : '';
    const n = outside.size === 1 ? 'a file' : `${outside.size} files`;
    const button = certs ? 'Continue' : 'Upload';
    const choice = await vscode.window.showWarningMessage(
      certs ? `Use ${n} from outside the workspace folder?` : `Upload ${n} from outside the workspace folder?`,
      { modal: true, detail: `${list}${more}\n\n${certs ? 'Client certificates are presented to the server during the TLS handshake (the private key never leaves this machine); other files are uploaded. ' : ''}Only continue if you chose these files yourself. Request files from a shared repository should only reference files inside the workspace.` },
      button,
    );
    if (choice !== button) return undefined;
  }
  const allowed = new Set(outside.keys());
  return makeFileReader(root, (abs) => allowed.has(abs));
}
