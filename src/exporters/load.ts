import { readRequest, FolderNode } from '../model/store';
import type { ExportFolder } from './export';

/** Read every request under a tree node; unreadable files are reported, not exported. */
export function loadExportTree(node: FolderNode): { folder: ExportFolder; errors: string[] } {
  const errors: string[] = [];
  const conv = (f: FolderNode): ExportFolder => ({
    name: f.name,
    folders: f.folders.map(conv),
    requests: f.requests.flatMap((r) => {
      try { return [readRequest(r.file)]; } catch (e) { errors.push(`${r.name}: not exported (${(e as Error).message})`); return []; }
    }),
  });
  return { folder: conv(node), errors };
}
