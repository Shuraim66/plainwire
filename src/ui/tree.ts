import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { FolderNode, RequestNode, scanFolder } from '../model/store';

export type Node = FolderNode | RequestNode;

export class RequestTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private root: FolderNode | undefined;

  constructor(private apiDir: () => string | undefined) {}

  refresh(): void {
    this.root = undefined;
    this.emitter.fire(undefined);
  }

  rootNode(): FolderNode | undefined {
    const dir = this.apiDir();
    if (!dir) return undefined;
    if (!this.root) this.root = fs.existsSync(dir) ? scanFolder(dir) : { type: 'folder', name: path.basename(dir), dir, folders: [], requests: [] };
    return this.root;
  }

  getChildren(el?: Node): Node[] {
    const f = el ? (el.type === 'folder' ? el : undefined) : this.rootNode();
    if (!f) return [];
    return [...f.folders, ...f.requests];
  }

  getParent(el: Node): Node | undefined {
    const target = el.type === 'folder' ? el.dir : el.file;
    const find = (f: FolderNode): FolderNode | undefined => {
      if (f.folders.some((c) => c.dir === target) || f.requests.some((r) => r.file === target)) return f;
      for (const c of f.folders) {
        const r = find(c);
        if (r) return r;
      }
      return undefined;
    };
    const root = this.rootNode();
    const p = root ? find(root) : undefined;
    return p === root ? undefined : p;
  }

  getTreeItem(el: Node): vscode.TreeItem {
    if (el.type === 'folder') {
      const item = new vscode.TreeItem(el.name, vscode.TreeItemCollapsibleState.Collapsed);
      item.contextValue = 'folder';
      item.resourceUri = vscode.Uri.file(el.dir);
      item.iconPath = vscode.ThemeIcon.Folder;
      item.id = el.dir;
      return item;
    }
    const item = new vscode.TreeItem(el.name, vscode.TreeItemCollapsibleState.None);
    item.contextValue = 'request';
    item.id = el.file;
    item.description = el.error ? 'invalid file' : el.method;
    item.tooltip = el.error ? `${path.basename(el.file)}: ${el.error}` : `${el.method} - ${path.basename(el.file)}`;
    item.iconPath = el.error ? new vscode.ThemeIcon('warning') : new vscode.ThemeIcon(methodIcon(el.method));
    item.command = el.error
      ? { command: 'vscode.open', title: 'Open File', arguments: [vscode.Uri.file(el.file)] }
      : { command: 'localApiClient.openRequest', title: 'Open Request', arguments: [el] };
    return item;
  }
}

function methodIcon(m: string): string {
  switch (m) {
    case 'GET':
      return 'arrow-down';
    case 'POST':
      return 'arrow-up';
    case 'PUT':
    case 'PATCH':
      return 'edit';
    case 'DELETE':
      return 'trash';
    default:
      return 'globe';
  }
}
