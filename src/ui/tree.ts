import * as fs from 'node:fs';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { FolderNode, RequestNode, scanFolder } from '../model/store';

export type Node = FolderNode | RequestNode;

export class RequestTree implements vscode.TreeDataProvider<Node> {
  private readonly emitter = new vscode.EventEmitter<Node | undefined>();
  readonly onDidChangeTreeData = this.emitter.event;
  private root: FolderNode | undefined;

  constructor(private apiDir: () => string | undefined, private extensionUri?: vscode.Uri) {}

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
    item.contextValue = requestContextValue(el.method);
    item.id = el.file;
    // resourceUri lets SCM/problem decorations show; the explicit label (el.name) is kept.
    item.resourceUri = vscode.Uri.file(el.file);
    item.description = el.error ? 'invalid file' : undefined;
    item.tooltip = el.error ? `${path.basename(el.file)}: ${el.error}` : `${el.method} - ${path.basename(el.file)}`;
    if (el.error) item.iconPath = new vscode.ThemeIcon('warning');
    else if (this.extensionUri) {
      const icon = methodIconFiles(el.method);
      item.iconPath = {
        light: vscode.Uri.joinPath(this.extensionUri, 'media', 'methods', icon.light),
        dark: vscode.Uri.joinPath(this.extensionUri, 'media', 'methods', icon.dark),
      };
    } else item.iconPath = new vscode.ThemeIcon('globe');
    item.command = el.error
      ? { command: 'vscode.open', title: 'Open File', arguments: [vscode.Uri.file(el.file)] }
      : { command: 'plainwire.openRequest', title: 'Open Request', arguments: [el] };
    return item;
  }
}

const ICON_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'WS', 'SSE', 'GRPC', 'SIO']);

/** Map an HTTP method to its badge icon file names in media/methods (pure). */
export function methodIconFiles(method: string): { light: string; dark: string } {
  const m = (method || '').toUpperCase();
  const base = ICON_METHODS.has(m) ? m : 'OTHER';
  return { light: `${base}-light.svg`, dark: `${base}.svg` };
}

/**
 * Tree item context value per protocol (pure). Menus key on it: Copy as cURL and
 * snippets only for HTTP/GraphQL (`request`) and SSE (`request.sse`); WebSocket,
 * Socket.IO and gRPC have no cURL form.
 */
export function requestContextValue(method: string): string {
  const m = (method || '').toUpperCase();
  return m === 'SSE' ? 'request.sse' : m === 'WS' ? 'request.ws' : m === 'SIO' ? 'request.sio' : m === 'GRPC' ? 'request.grpc' : 'request';
}
