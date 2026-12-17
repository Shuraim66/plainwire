import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { restoreTarget } from '../src/ui/restore';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-restore-'));
const api = path.join(root, 'plainwire');
fs.mkdirSync(path.join(api, 'users'), { recursive: true });
fs.writeFileSync(path.join(api, 'users', 'get.json'), '{}');
fs.writeFileSync(path.join(root, 'outside.json'), '{}');
const src = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

describe('request tabs restored after window reload', () => {
  it('accepts a saved workspace-relative request file inside the requests folder', () => {
    expect(restoreTarget({ file: 'plainwire/users/get.json', activeTab: 'body' }, root, api)).toBe(path.join(api, 'users', 'get.json'));
  });
  it('refuses missing, outside, traversal, non-json, absolute-outside and malformed state', () => {
    for (const st of [{ file: 'plainwire/users/gone.json' }, { file: 'outside.json' }, { file: 'plainwire/../outside.json' }, { file: '../etc/passwd' }, { file: 'plainwire/users' }, { file: path.join(root, 'outside.json') }, { file: 5 }, {}, null, undefined, 'x'])
      expect(restoreTarget(st, root, api)).toBeUndefined();
    expect(restoreTarget({ file: 'plainwire/users/get.json' }, undefined, undefined)).toBeUndefined();
  });
  it('refuses a symlink that points outside the requests folder', () => {
    const link = path.join(api, 'link.json');
    try { fs.symlinkSync(path.join(root, 'outside.json'), link); } catch { return; }
    expect(restoreTarget({ file: 'plainwire/link.json' }, root, api)).toBeUndefined();
  });
  it('wiring: serializer registered for the request view type, activation event, webview keeps the file in its state', () => {
    expect(src('src/extension.ts')).toMatch(/registerWebviewPanelSerializer\(REQUEST_VIEW_TYPE/);
    expect(src('src/ui/editorPanel.ts')).toMatch(/REQUEST_VIEW_TYPE = 'plainwire\.request'/);
    expect(JSON.parse(src('package.json')).activationEvents).toContain('onWebviewPanel:plainwire.request');
    const js = src('media/editor.js');
    expect(js).toMatch(/file: typeof saved\.file === 'string' \? saved\.file : undefined/);
    expect(js).toMatch(/ui\.file = m\.file; persist\(\)/);
  });
});
