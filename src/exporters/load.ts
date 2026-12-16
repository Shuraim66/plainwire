import { readRequest, FolderNode } from '../model/store';
import type { ExportFolder } from './export';
import { resolveInherited } from '../model/folderSettings';

/** Read every request under a tree node; unreadable files are reported, not exported. */
/** Folder settings (_folder.json) are applied: exports show what is actually sent. */
export function loadExportTree(node: FolderNode, apiDir?: string): { folder: ExportFolder; errors: string[] } {
  const errors: string[] = [];
  const conv = (f: FolderNode): ExportFolder => ({
    name: f.name,
    folders: f.folders.map(conv),
    requests: f.requests.flatMap((r) => {
      try { return [resolveInherited(readRequest(r.file), r.file, apiDir)]; } catch (e) { errors.push(`${r.name}: not exported (${(e as Error).message})`); return []; }
    }),
  });
  return { folder: conv(node), errors };
}
