/**
 * Activity view (sidebar): every send from a request editor, newest first,
 * across requests, persisted per workspace (workspaceState, capped). Filter
 * with a query (status:5xx, method:post, env:staging, error, free text);
 * click an entry to re-open its request.
 */
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { ActivityEntry, addActivity, describeActivity, filterActivity, sanitizeActivity } from '../model/activity';

const KEY = 'plainwire.activity';

export class ActivityLog implements vscode.TreeDataProvider<ActivityEntry> {
  private changed = new vscode.EventEmitter<void>();
  readonly onDidChangeTreeData = this.changed.event;
  query = '';

  constructor(private ctx: vscode.ExtensionContext, private root: () => string | undefined) {}

  entries(): ActivityEntry[] {
    return sanitizeActivity(this.ctx.workspaceState.get<unknown>(KEY, []));
  }

  /** Record a send. `file` is absolute; stored relative to the workspace root. */
  async add(e: Omit<ActivityEntry, 'id' | 'file'> & { file: string }): Promise<void> {
    const root = this.root();
    const rel = root ? path.relative(root, e.file).split(path.sep).join('/') : path.basename(e.file);
    await this.ctx.workspaceState.update(KEY, addActivity(this.entries(), { ...e, file: rel }));
    this.changed.fire();
  }

  async clear(): Promise<void> {
    await this.ctx.workspaceState.update(KEY, []);
    this.changed.fire();
  }

  setQuery(q: string): void {
    this.query = q.trim();
    void vscode.commands.executeCommand('setContext', 'plainwire.activityFiltered', !!this.query);
    this.changed.fire();
  }

  absolute(e: ActivityEntry): string | undefined {
    const root = this.root();
    if (!root) return undefined;
    const abs = path.resolve(root, e.file);
    // Stored paths come from our own state, but never open anything outside the workspace.
    return abs.startsWith(path.resolve(root) + path.sep) ? abs : undefined;
  }

  getTreeItem(e: ActivityEntry): vscode.TreeItem {
    const item = new vscode.TreeItem(`${e.method} ${e.name}`, vscode.TreeItemCollapsibleState.None);
    item.id = 'activity-' + e.id;
    item.description = describeActivity(e);
    const abs = this.absolute(e);
    const exists = !!abs && fs.existsSync(abs);
    item.tooltip = new vscode.MarkdownString(undefined, false);
    item.tooltip.appendText(`${e.method} ${e.url}\n${e.file}${exists ? '' : ' (deleted)'}\n${e.env ? `env ${e.env} · ` : ''}${new Date(e.at).toLocaleString()}`);
    item.iconPath = new vscode.ThemeIcon(e.error || e.status === 0 || e.status >= 400 ? 'error' : 'pass', new vscode.ThemeColor(e.error || e.status === 0 || e.status >= 400 ? 'testing.iconFailed' : 'testing.iconPassed'));
    item.contextValue = 'activity';
    item.command = { command: 'plainwire.activity.open', title: 'Open request', arguments: [e] };
    return item;
  }

  getChildren(e?: ActivityEntry): ActivityEntry[] {
    return e ? [] : filterActivity(this.entries(), this.query);
  }
}
