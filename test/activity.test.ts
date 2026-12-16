// Activity view (Window 1 item 8): sends across requests, filter/search, click re-opens.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('vscode', () => {
  class EventEmitter { listeners: (() => void)[] = []; event = (l: () => void) => { this.listeners.push(l); }; fire() { for (const l of this.listeners) l(); } }
  class TreeItem { constructor(public label: string, public collapsibleState: number) {} [k: string]: unknown }
  class MarkdownString { value = ''; appendText(t: string) { this.value += t; return this; } }
  class ThemeIcon { constructor(public id: string, public color?: unknown) {} }
  class ThemeColor { constructor(public id: string) {} }
  return { EventEmitter, TreeItem, MarkdownString, ThemeIcon, ThemeColor, TreeItemCollapsibleState: { None: 0 }, commands: { executeCommand: vi.fn() } };
});
import { ActivityEntry, addActivity, ACTIVITY_MAX, filterActivity, sanitizeActivity } from '../src/model/activity';
import { ActivityLog } from '../src/ui/activityView';

/* eslint-disable @typescript-eslint/no-explicit-any */
const e = (over: Partial<ActivityEntry>): Omit<ActivityEntry, 'id'> => ({ at: new Date().toISOString(), file: 'plainwire/a.json', name: 'a', method: 'GET', url: 'http://x/a', status: 200, timeMs: 5, error: false, env: null, ...over });

describe('activity model', () => {
  it('newest first, increasing ids, capped', () => {
    let l: ActivityEntry[] = [];
    for (let i = 0; i < ACTIVITY_MAX + 5; i++) l = addActivity(l, e({ name: 'r' + i }));
    expect(l).toHaveLength(ACTIVITY_MAX);
    expect(l[0].name).toBe('r' + (ACTIVITY_MAX + 4));
    expect(l[0].id).toBeGreaterThan(l[1].id);
  });
  it('filter: free text, status:5xx, status:404, method:, env:, error; all terms must match', () => {
    let l: ActivityEntry[] = [];
    l = addActivity(l, e({ name: 'Get users', url: 'https://api/users', status: 200, env: 'dev' }));
    l = addActivity(l, e({ name: 'Create order', method: 'POST', url: 'https://api/orders', status: 500, env: 'staging' }));
    l = addActivity(l, e({ name: 'Missing', url: 'https://api/nope', status: 404 }));
    l = addActivity(l, e({ name: 'Down', status: 0, error: true }));
    const names = (q: string) => filterActivity(l, q).map((x) => x.name);
    expect(names('')).toHaveLength(4);
    expect(names('USERS')).toEqual(['Get users']);
    expect(names('status:5xx')).toEqual(['Create order']);
    expect(names('status:404')).toEqual(['Missing']);
    expect(names('method:post')).toEqual(['Create order']);
    expect(names('env:stag')).toEqual(['Create order']);
    expect(names('error')).toEqual(['Down', 'Missing', 'Create order']);
    expect(names('api status:2xx')).toEqual(['Get users']);
  });
  it('sanitize drops malformed stored entries', () => {
    expect(sanitizeActivity([{ id: 1, file: 'a.json', status: 'x' }, { nope: true }, null]).map((x) => [x.id, x.status])).toEqual([[1, 0]]);
    expect(sanitizeActivity('junk')).toEqual([]);
  });
});

describe('activity view', () => {
  function makeLog(root: string) {
    let state: unknown = [];
    const ctx = { workspaceState: { get: () => state, update: async (_k: string, v: unknown) => { state = v; } } } as any;
    return new ActivityLog(ctx, () => root);
  }
  it('records sends with workspace-relative paths; items open the request; filter applies', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-act-'));
    fs.mkdirSync(path.join(root, 'plainwire'));
    const file = path.join(root, 'plainwire', 'users.json');
    fs.writeFileSync(file, '{}');
    const log = makeLog(root);
    let fired = 0;
    log.onDidChangeTreeData(() => fired++);
    await log.add({ ...e({ name: 'users', status: 200 }), file });
    await log.add({ ...e({ name: 'orders', method: 'POST', status: 500 }), file: path.join(root, 'plainwire', 'orders.json') });
    expect(fired).toBe(2);
    const kids = log.getChildren();
    expect(kids.map((k) => [k.name, k.file])).toEqual([['orders', 'plainwire/orders.json'], ['users', 'plainwire/users.json']]);
    const item = log.getTreeItem(kids[1]) as any;
    expect(item.label).toBe('GET users');
    expect(item.description).toMatch(/^200 · 5 ms · /);
    expect(item.command).toMatchObject({ command: 'plainwire.activity.open', arguments: [kids[1]] });
    expect(log.absolute(kids[1])).toBe(file);
    expect((log.getTreeItem(kids[0]) as any).tooltip.value).toContain('(deleted)');
    log.setQuery('status:5xx');
    expect(log.getChildren().map((k) => k.name)).toEqual(['orders']);
    await log.clear();
    expect(log.getChildren()).toEqual([]);
  });
  it('never resolves a stored path outside the workspace', () => {
    const log = makeLog('/ws');
    expect(log.absolute({ ...e({}), id: 1, file: '../etc/passwd' } as ActivityEntry)).toBeUndefined();
  });
  it('package.json contributes the view, its title actions and the welcome text', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8'));
    expect(pkg.contributes.views.plainwire.map((v: any) => v.id)).toEqual(['plainwire.requests', 'plainwire.environments', 'plainwire.activity']);
    const title = pkg.contributes.menus['view/title'].filter((m: any) => m.when.includes('plainwire.activity')).map((m: any) => m.command);
    expect(title).toEqual(['plainwire.activity.filter', 'plainwire.activity.clearFilter', 'plainwire.activity.clear']);
  });
});

describe('activity sources (runner, load, stream)', () => {
  it('source is kept by sanitize, filterable with source:, and shown in the description', async () => {
    const A = await import('../src/model/activity');
    let list: any[] = []; // eslint-disable-line @typescript-eslint/no-explicit-any
    const base = { at: new Date().toISOString(), file: 'a.json', name: 'a', method: 'GET', url: 'http://x', status: 200, timeMs: 3, error: false, env: null };
    list = A.addActivity(list, base);
    list = A.addActivity(list, { ...base, method: 'WS', status: 101, source: 'stream' });
    list = A.addActivity(list, { ...base, source: 'runner' });
    list = A.addActivity(list, { ...base, method: 'LOAD', source: 'load' });
    const clean = A.sanitizeActivity(JSON.parse(JSON.stringify([...list, { ...list[0], id: 99, source: 'evil' }])));
    expect(clean.map((e) => e.source)).toEqual(['load', 'runner', 'stream', undefined, undefined]);
    expect(A.filterActivity(clean, 'source:stream').map((e) => e.method)).toEqual(['WS']);
    expect(A.filterActivity(clean, 'source:editor')).toHaveLength(2);
    expect(A.describeActivity(clean[2])).toMatch(/^\[stream\] 101/);
  });
});
