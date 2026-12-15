// Request editor layout (Window 1 item 2): Row 1 Protocol | Method | URL | Send,
// Row 2 environment + secondary actions + overflow + file path, Row 3 tabs.
// happy-dom has no layout engine, so narrow-width behaviour is checked on the
// CSS rules that implement it (container queries, nowrap, flex), plus the DOM.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';

const css = fs.readFileSync(path.join(__dirname, '..', 'media', 'editor.css'), 'utf8');
/* eslint-disable @typescript-eslint/no-explicit-any */
const kids = (el: any) => Array.from(el.children as ArrayLike<any>);
const rule = (sel: string) => {
  const m = css.match(new RegExp('(^|\\n)' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}'));
  return m ? m[2] : '';
};

async function open(over: Record<string, unknown> = {}) {
  const h = await loadWebview();
  await h.post({ type: 'load', request: httpRequest(over), file: 'plainwire/users/get-user.json' });
  await h.post({ type: 'env', active: 'staging-with-a-very-long-environment-name' });
  return h;
}

describe('request editor layout', () => {
  it('Row 1 is exactly Protocol | Method | URL | Send (one primary button)', async () => {
    const h = await open();
    const row = h.document.querySelector('.urlbar')!;
    expect(kids(row).map((e) => e.className.split(' ')[0] + ':' + e.tagName)).toEqual(['t:SELECT', 't:SELECT', 'urlwrap:DIV', 'btn:BUTTON']);
    expect(kids(row)[0].className).toContain('proto');
    expect(kids(row)[1].className).toContain('method');
    expect(kids(row)[3].textContent).toBe('Send');
    expect(row.querySelectorAll('.btn').length).toBe(1);
    await h.close();
  });

  it('Row 2: environment first, secondary actions, overflow, file path last; Row 3 tabs after', async () => {
    const h = await open();
    const bar = h.document.querySelector('.actionbar')!;
    const items = kids(bar);
    expect(items[0].className).toContain('env');
    expect(items.at(-1).className).toContain('filelink');
    expect(items.at(-1).textContent).toBe('plainwire/users/get-user.json');
    const labels = items.filter((e) => e.className.includes('act')).map((e) => e.textContent);
    expect(labels).toEqual(['Save', 'Copy as cURL', 'Snippets', 'Load Test']);
    expect(bar.querySelector('.more')).toBeTruthy();
    const sec = h.document.getElementById('req')!;
    const order = kids(sec).map((e) => e.className.split(' ')[0]);
    expect(order.indexOf('urlbar')).toBeLessThan(order.indexOf('actionbar'));
    expect(order.indexOf('actionbar')).toBeLessThan(order.indexOf('subtabs'));
    await h.close();
  });

  it('environment name truncates with the full name on hover', async () => {
    const h = await open();
    const env = h.document.querySelector('.actionbar .env')!;
    expect(env.getAttribute('title')).toContain('staging-with-a-very-long-environment-name');
    expect(rule('.btn2.env .env-name')).toMatch(/text-overflow: ellipsis/);
    expect(rule('.btn2.env')).toMatch(/max-width/);
    await h.close();
  });

  it('overflow menu lists every secondary action (incl. rare ones) and runs them', async () => {
    const h = await open();
    const more = h.document.querySelector('.actionbar .more') as any;
    const menu = h.document.querySelector('.more-menu') as any;
    expect(menu.hidden).toBe(true);
    more.click();
    expect(menu.hidden).toBe(false);
    const names = Array.from(menu.querySelectorAll('.more-item') as ArrayLike<any>).map((b) => b.textContent);
    expect(names).toEqual(['Save', 'Copy as cURL', 'Snippets', 'Load Test', 'Cookies', 'Open request file']);
    (Array.from(menu.querySelectorAll('.more-item') as ArrayLike<any>).find((b) => b.textContent === 'Load Test')).click();
    expect(h.posted.some((m) => m.type === 'loadTest')).toBe(true);
    expect(menu.hidden).toBe(true);
    await h.close();
  });

  it('nothing wraps: rows are nowrap flex, buttons never break lines, URL is the only growing control', () => {
    expect(rule('.urlbar')).toMatch(/flex-wrap: nowrap/);
    expect(rule('.actionbar')).toMatch(/flex-wrap: nowrap/);
    expect(rule('.actionbar > *')).toMatch(/white-space: nowrap/);
    expect(rule('.urlbar > select, .urlbar > button')).toMatch(/flex: none/);
    expect(rule('.urlwrap')).toMatch(/flex: 1 1 auto; min-width: 0/);
    // protocol + method compact fixed widths
    expect(css).toMatch(/select\.proto \{[^}]*width: 92px/);
    expect(rule('select.method')).toMatch(/width: 78px/);
  });

  it('narrow width: secondary actions collapse to the overflow menu via container queries (Load Test, Snippets, then Copy as cURL)', async () => {
    expect(rule('.req')).toMatch(/container-type: inline-size/);
    const q = [...css.matchAll(/@container req \(max-width: (\d+)px\) \{([^\n]*)\}/g)].map((m) => [Number(m[1]), m[2]] as const);
    const hiddenAt = (cls: string) => q.filter(([, body]) => body.includes(cls)).map(([w]) => w)[0];
    expect(hiddenAt('.opt-1')).toBeGreaterThan(hiddenAt('.opt-3'));
    expect(hiddenAt('.opt-3')).toBeGreaterThan(hiddenAt('.opt-2'));
    const h = await open();
    const cls = (label: string) => Array.from(h.document.querySelectorAll('.actionbar .act') as ArrayLike<any>).find((b) => b.textContent === label).className;
    expect(cls('Load Test')).toContain('opt-1');
    expect(cls('Snippets')).toContain('opt-3');
    expect(cls('Copy as cURL')).toContain('opt-2');
    expect(cls('Save')).not.toContain('opt');
    await h.close();
  });

  it('response panel is always on the right (side layout) at any width', async () => {
    const h = await open();
    expect(h.document.getElementById('layout')!.className).toContain('side');
    await h.close();
  });

  it('file path is small, muted, right-aligned and truncates (full path in tooltip)', async () => {
    const h = await open();
    expect(rule('.actionbar .filelink')).toMatch(/margin-left: auto/);
    expect(rule('.actionbar .filelink')).toMatch(/text-overflow: ellipsis/);
    expect(h.document.querySelector('.actionbar .filelink')!.getAttribute('title')).toContain('plainwire/users/get-user.json');
    await h.close();
  });
});
