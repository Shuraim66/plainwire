import * as path from 'node:path';
import * as vscode from 'vscode';
import { executeMove, planMove } from '../model/move';
import { RequestPanel } from './editorPanel';
import type { Node } from './tree';

export const TREE_MIME = 'application/vnd.code.tree.plainwire.requests';

/**
 * Drag requests and folders onto a folder (or onto a request: its folder, or
 * empty space: the requests folder) to move the files. Folders cannot go into
 * themselves or their subfolders; name clashes ask before replacing. Open
 * request tabs follow the move and pick up the new folder settings.
 */
export class RequestTreeDnd implements vscode.TreeDragAndDropController<Node> {
  readonly dragMimeTypes = [TREE_MIME];
  readonly dropMimeTypes = [TREE_MIME];

  constructor(private apiDir: () => string | undefined, private refresh: () => void) {}

  handleDrag(source: readonly Node[], data: vscode.DataTransfer): void {
    data.set(TREE_MIME, new vscode.DataTransferItem(source));
  }

  async handleDrop(target: Node | undefined, data: vscode.DataTransfer): Promise<void> {
    const api = this.apiDir();
    const item = data.get(TREE_MIME);
    if (!api || !item) return;
    const nodes = item.value as Node[];
    if (!Array.isArray(nodes) || !nodes.length) return;
    const targetDir = !target ? api : target.type === 'folder' ? target.dir : path.dirname(target.file);
    const plan = planMove(nodes.map((n) => ({ type: n.type, path: n.type === 'folder' ? n.dir : n.file })), targetDir, api);
    const notes = plan.skipped.filter((s) => s.reason !== 'already in that folder');
    if (notes.length) void vscode.window.showWarningMessage(`Plainwire: cannot move ${notes.map((s) => `"${path.basename(s.path)}" (${s.reason})`).join(', ')}.`);
    if (!plan.items.length) return;
    const conflicts = plan.items.filter((i) => i.conflict);
    let overwrite = false;
    if (conflicts.length) {
      const names = conflicts.map((c) => `"${path.basename(c.conflict!)}"`).join(', ');
      const pick = await vscode.window.showWarningMessage(
        `${names} already exist${conflicts.length === 1 ? 's' : ''} in "${path.basename(targetDir)}". Replace? The replaced ${conflicts.length === 1 ? 'item is' : 'items are'} moved to the trash when possible.`,
        { modal: true }, 'Replace', 'Skip Conflicts');
      if (!pick) return;
      overwrite = pick === 'Replace';
    }
    // Replaced entries go to the trash when possible; tabs on them close.
    if (overwrite) {
      for (const c of conflicts) {
        RequestPanel.onPathRemoved(c.conflict!);
        try { await vscode.workspace.fs.delete(vscode.Uri.file(c.conflict!), { recursive: true, useTrash: true }); } catch { /* executeMove removes it */ }
      }
    }
    const res = executeMove(plan, overwrite);
    for (const m of res.moved) RequestPanel.onPathMoved(m.from, m.to);
    if (res.failed.length) void vscode.window.showErrorMessage(`Plainwire: move failed for ${res.failed.map((f) => `"${path.basename(f.path)}" (${f.reason})`).join(', ')}.`);
    this.refresh();
  }
}
