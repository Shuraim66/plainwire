// Docs tab: own tab in every protocol, Markdown preview built from DOM nodes
// (raw HTML stays text), template from names only, links go through the host.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';
import { exportHttpFile } from '../src/exporters/export';
import { normalizeRequest } from '../src/model/schema';

const base = fs.readFileSync(path.join(__dirname, '..', 'media', 'base.css'), 'utf8');
/* eslint-disable @typescript-eslint/no-explicit-any */
async function open(over: Record<string, unknown> = {}) {
  const h = await loadWebview();
  await h.post({ type: 'load', request: httpRequest(over), file: 'plainwire/r.json' });
  return h;
}
const tab = (h: any, id: string) => h.document.querySelector(`.req .subtabs .st[data-tab="${id}"]`);
const click = async (el: any) => { el.click(); await new Promise((r) => setTimeout(r, 0)); };
const lastSave = (h: any) => [...h.posted].reverse().find((m: any) => m.type === 'save') as any;

describe('Docs tab', () => {
  it('is a tab for HTTP, WebSocket and gRPC requests, before Settings', async () => {
    for (const over of [{}, { protocol: 'ws', url: 'ws://localhost/x' }, { protocol: 'grpc', url: 'localhost:50051', grpc: {} }]) {
      const h = await open(over);
      const ids = Array.from(h.document.querySelectorAll('.req .subtabs .st')).map((e: any) => e.getAttribute('data-tab'));
      expect(ids).toContain('docs');
      expect(ids.indexOf('docs')).toBe(ids.indexOf('settings') - 1);
      await h.close();
    }
  });

  it('Settings no longer hides a Notes box; it links to the Docs tab', async () => {
    const h = await open();
    await click(tab(h, 'settings'));
    expect(h.document.querySelector('textarea.notes')).toBeNull();
    await click(h.document.querySelector('.docs-link'));
    expect(tab(h, 'docs').getAttribute('aria-selected')).toBe('true');
    await h.close();
  });

  it('empty docs open in Edit with a template built from names only', async () => {
    const h = await open({ name: 'Get user', url: 'http://localhost/users/{{id}}', params: [{ name: 'expand', value: 'SECRETVAL' }],
      headers: [{ name: 'X-Api-Key', value: '{{KEY}}' }], auth: { type: 'bearer', token: 'tok-SECRET' } });
    await click(tab(h, 'docs'));
    expect(h.document.querySelector('textarea.docs-area')).toBeTruthy();
    expect(tab(h, 'docs').querySelector('.n')).toBeNull();
    await click(h.document.querySelector('.docs-template'));
    const ta = h.document.querySelector('textarea.docs-area') as any;
    expect(ta.value).toContain('# Get user');
    expect(ta.value).toContain('`id` (path)');
    expect(ta.value).toContain('`expand` (query)');
    expect(ta.value).toContain('`X-Api-Key`');
    expect(ta.value).toContain('Uses bearer');
    expect(ta.value).not.toMatch(/SECRET/);
    expect(tab(h, 'docs').querySelector('.n')).toBeTruthy();
    await h.close();
  });

  it('typing saves docs; clearing removes the field', async () => {
    const h = await open();
    await click(tab(h, 'docs'));
    const ta = h.document.querySelector('textarea.docs-area') as any;
    ta.value = 'hello'; ta.dispatchEvent(new h.window.Event('input'));
    await new Promise((r) => setTimeout(r, 700));
    expect(lastSave(h).request.docs).toBe('hello');
    expect(tab(h, 'docs').querySelector('.n')).toBeTruthy();
    ta.value = ''; ta.dispatchEvent(new h.window.Event('input'));
    await new Promise((r) => setTimeout(r, 700));
    expect(lastSave(h).request.docs).toBeUndefined();
    await h.close();
  });

  it('existing docs open in Preview with Markdown rendered and HTML kept as text', async () => {
    const h = await open({ docs: '# Title\n\nSome **bold** and `code` and *em*.\n\n- one\n- [x] done\n\n1. first\n\n```json\n{"a":1}\n```\n\n> note\n\n<img src=x onerror=alert(1)>\n\n[site](https://example.com) [bad](javascript:alert(1))' });
    await click(tab(h, 'docs'));
    const md = h.document.querySelector('.md') as any;
    expect(md.querySelector('h2').textContent).toBe('Title');
    expect(md.querySelector('strong').textContent).toBe('bold');
    expect(md.querySelector('p code').textContent).toBe('code');
    expect(md.querySelector('em').textContent).toBe('em');
    expect(md.querySelectorAll('ul li').length).toBe(2);
    expect(md.querySelector('li.task input').checked).toBe(true);
    expect(md.querySelector('ol li').textContent).toBe('first');
    expect(md.querySelector('pre.md-code').textContent).toBe('{"a":1}');
    expect(md.querySelector('blockquote').textContent).toBe('note');
    expect(md.querySelector('img')).toBeNull();
    expect(md.textContent).toContain('<img src=x onerror=alert(1)>');
    const links = md.querySelectorAll('a.md-link');
    expect(links.length).toBe(1);
    await click(links[0]);
    expect(h.posted.at(-1)).toEqual({ type: 'openLink', url: 'https://example.com' });
    expect(md.querySelector('.md-link-text').textContent).toBe('bad');
    await h.close();
  });

  it('Edit / Preview toggle switches views', async () => {
    const h = await open({ docs: 'x' });
    await click(tab(h, 'docs'));
    expect(h.document.querySelector('.md')).toBeTruthy();
    await click(h.document.querySelector('.docs-tools .seg button'));
    expect((h.document.querySelector('textarea.docs-area') as any).value).toBe('x');
    await h.close();
  });

  it('tab row never wraps; tabs never shrink (scrolls instead)', () => {
    expect(base).toMatch(/\.subtabs \{[^}]*flex-wrap: nowrap[^}]*overflow-x: auto/);
    expect(base).toMatch(/\.subtabs \.st \{[^}]*flex: none[^}]*white-space: nowrap/);
  });
});

describe('.http export keeps docs', () => {
  it('writes docs as comment lines under the title', () => {
    const r = normalizeRequest({ kind: 'request', version: 1, name: 'a', method: 'GET', url: 'http://x/', docs: 'Line one\n\nLine two' });
    const out = exportHttpFile({ name: 'c', requests: [r], folders: [] });
    expect(out.text).toContain('### a\n# Line one\n#\n# Line two\nGET http://x/');
  });
});
