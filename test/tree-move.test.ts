// Requests tree drag-move: planMove / executeMove / movedPath (pure), plus the
// wiring (controller registered, tabs follow, inherited folder settings apply
// at the new location).
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { executeMove, movedPath, planMove } from '../src/model/move';
import { resolveInherited } from '../src/model/folderSettings';
import { readRequest } from '../src/model/store';

let api = '';
const rq = (name: string) => JSON.stringify({ kind: 'request', version: 1, name, method: 'GET', url: 'http://localhost/x', params: [], headers: [], body: { type: 'none' }, auth: { type: 'inherit' } });
const w = (rel: string, text: string) => { const f = path.join(api, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };

beforeEach(() => {
  api = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pw-move-')), 'plainwire');
  w('a/one.json', rq('one'));
  w('a/inner/two.json', rq('two'));
  w('b/one.json', rq('other one'));
  w('b/_folder.json', JSON.stringify({ kind: 'folder', version: 1, headers: [{ name: 'X-Tenant', value: 'b' }], auth: { type: 'bearer', token: 'tok-b' } }));
  w('c/keep.json', rq('keep'));
});
afterEach(() => fs.rmSync(path.dirname(api), { recursive: true, force: true }));

const P = (rel: string) => path.join(api, rel);

describe('planMove', () => {
  it('request into a folder; folder into root; same folder is a no-op', () => {
    const p = planMove([{ type: 'request', path: P('c/keep.json') }, { type: 'folder', path: P('a/inner') }, { type: 'request', path: P('a/one.json') }], P('c'), api);
    expect(p.items.map((i) => i.dest)).toEqual([P('c/inner'), P('c/one.json')]);
    expect(p.skipped.map((s) => s.reason)).toContain('already in that folder');
    expect(planMove([{ type: 'folder', path: P('a/inner') }], api, api).items[0].dest).toBe(P('inner'));
  });
  it('folder into itself or a descendant is refused', () => {
    expect(planMove([{ type: 'folder', path: P('a') }], P('a'), api).skipped[0].reason).toMatch(/into itself/);
    expect(planMove([{ type: 'folder', path: P('a') }], P('a/inner'), api).skipped[0].reason).toMatch(/own subfolders/);
    expect(planMove([{ type: 'folder', path: P('a') }], P('a/inner'), api).items).toHaveLength(0);
  });
  it('outside the requests folder, the requests folder itself, nested selection', () => {
    expect(planMove([{ type: 'request', path: P('a/one.json') }], path.dirname(api), api).items).toHaveLength(0);
    expect(planMove([{ type: 'folder', path: api }], P('a'), api).skipped[0].reason).toMatch(/cannot be moved/);
    const p = planMove([{ type: 'folder', path: P('a') }, { type: 'request', path: P('a/one.json') }], P('c'), api);
    expect(p.items.map((i) => i.path)).toEqual([P('a')]);
  });
  it('symlinked target pointing outside is refused', () => {
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-out-'));
    fs.symlinkSync(out, P('link'));
    expect(planMove([{ type: 'request', path: P('a/one.json') }], P('link'), api).items).toHaveLength(0);
    fs.rmSync(out, { recursive: true, force: true });
  });
  it('name clash (any case) is a conflict; file vs folder clash refused', () => {
    w('c/ONE.json', rq('upper'));
    expect(planMove([{ type: 'request', path: P('a/one.json') }], P('c'), api).items[0].conflict).toBe(P('c/ONE.json'));
    fs.mkdirSync(P('c/inner.json'));
    w('x/inner.json', rq('i'));
    expect(planMove([{ type: 'request', path: P('x/inner.json') }], P('c'), api).skipped[0].reason).toMatch(/folder named/);
  });
});

describe('executeMove', () => {
  it('moves request and folder (with contents)', () => {
    const r = executeMove(planMove([{ type: 'request', path: P('c/keep.json') }, { type: 'folder', path: P('a/inner') }], P('b'), api), false);
    expect(r.failed).toEqual([]);
    expect(fs.existsSync(P('b/keep.json'))).toBe(true);
    expect(fs.existsSync(P('b/inner/two.json'))).toBe(true);
    expect(fs.existsSync(P('a/inner'))).toBe(false);
  });
  it('conflict without overwrite leaves both files; with overwrite replaces', () => {
    const plan = planMove([{ type: 'request', path: P('a/one.json') }], P('b'), api);
    const r1 = executeMove(plan, false);
    expect(r1.failed[0].reason).toMatch(/already exists/);
    expect(readRequest(P('b/one.json')).name).toBe('other one');
    const removed: string[] = [];
    const r2 = executeMove(plan, true, (p) => { removed.push(p); fs.rmSync(p); });
    expect(removed).toEqual([P('b/one.json')]);
    expect(r2.replaced).toEqual([P('b/one.json')]);
    expect(readRequest(P('b/one.json')).name).toBe('one');
    expect(fs.existsSync(P('a/one.json'))).toBe(false);
  });
  it('inherited folder settings apply from the new location', () => {
    const before = resolveInherited(readRequest(P('c/keep.json')), P('c/keep.json'), api);
    expect(before.headers.find((h) => h.name === 'X-Tenant')).toBeUndefined();
    executeMove(planMove([{ type: 'request', path: P('c/keep.json') }], P('b'), api), false);
    const after = resolveInherited(readRequest(P('b/keep.json')), P('b/keep.json'), api);
    expect(after.headers.find((h) => h.name === 'X-Tenant')?.value).toBe('b');
    expect(after.auth).toMatchObject({ type: 'bearer', token: 'tok-b' });
  });
});

describe('movedPath (open tabs follow)', () => {
  it('file move, folder move, unrelated', () => {
    expect(movedPath(P('a/one.json'), P('a/one.json'), P('b/one.json'))).toBe(P('b/one.json'));
    expect(movedPath(P('a/inner/two.json'), P('a'), P('c/a'))).toBe(P('c/a/inner/two.json'));
    expect(movedPath(P('ab/x.json'), P('a'), P('c/a'))).toBeUndefined();
  });
});

describe('wiring', () => {
  const src = (f: string) => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  it('tree view has the drag-and-drop controller; drop re-points tabs and refreshes', () => {
    expect(src('extension.ts')).toMatch(/dragAndDropController: new RequestTreeDnd/);
    const dnd = src('ui/treeDnd.ts');
    expect(dnd).toMatch(/application\/vnd\.code\.tree\.plainwire\.requests/);
    expect(dnd).toMatch(/RequestPanel\.onPathMoved/);
    expect(dnd).toMatch(/modal: true \}, 'Replace'/);
    expect(dnd).toMatch(/this\.refresh\(\)/);
    expect(src('ui/editorPanel.ts')).toMatch(/static onPathMoved[\s\S]*onFileRenamed\(file, next\)/);
  });
});
