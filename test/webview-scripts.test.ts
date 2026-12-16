import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';

type El = { value: string; click(): void; dispatchEvent(e: unknown): boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Scripts tab', () => {
  it('shows existing scripts, counts them, and edits are saved into req.scripts', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ scripts: { post: "pw.test('a', () => {})" } }), file: 'a.json' });
    const tab = [...h.document.querySelectorAll('.subtabs .st')].find((b) => b.getAttribute('data-tab') === 'scripts') as unknown as El & { textContent: string };
    expect(tab.textContent).toContain('1');
    tab.click();
    await sleep(0);
    const pre = h.document.querySelector('textarea[data-script="pre"]') as unknown as El;
    const post = h.document.querySelector('textarea[data-script="post"]') as unknown as El;
    expect(post.value).toBe("pw.test('a', () => {})");
    pre.value = "pw.variables.set('x','1')";
    pre.dispatchEvent(new h.window.Event('input'));
    post.value = '';
    post.dispatchEvent(new h.window.Event('input'));
    await sleep(800);
    const saves = h.posted.filter((m) => m.type === 'save' || (m as { request?: unknown }).request);
    const last = saves.at(-1) as { request: { scripts?: Record<string, string> } };
    expect(last.request.scripts).toEqual({ pre: "pw.variables.set('x','1')" });
    await h.close();
  });
});

import { normalizeRequest } from '../src/model/schema';
describe('Scripts round-trip through the host save path', () => {
  it('normalizeRequest keeps scripts', () => {
    expect(normalizeRequest(httpRequest({ scripts: { pre: 'a' } }) as never).scripts).toEqual({ pre: 'a' });
  });
});

describe('Scripts tab with the code editor bundle', () => {
  it('pre and post use full-width JavaScript code editors; edits save into req.scripts', async () => {
    /* eslint-disable @typescript-eslint/no-explicit-any */
    const views: any[] = [];
    (globalThis as any).__pwPre = (w: any) => {
      w.PlainwireBodyEditor = {
        setClipboardBridge() {}, setSchema() {}, contentTypeFor: () => 'application/json', validateJson: () => undefined, validateXml: () => undefined,
        create: (_host: any, o: any) => { const v = { text: o.doc, o, mode: o.mode, destroy() {} }; views.push(v); return v; },
        getText: (v: any) => v.text, setText() {}, insertAtCursor() {},
      };
    };
    const h = await loadWebview();
    delete (globalThis as any).__pwPre;
    await h.post({ type: 'load', request: httpRequest({ scripts: { post: 'x()' } }), file: 'a.json' });
    const tab = [...h.document.querySelectorAll('.subtabs .st')].find((b) => b.getAttribute('data-tab') === 'scripts') as unknown as El;
    tab.click();
    await sleep(0);
    const js = views.filter((v) => v.mode === 'javascript');
    expect(js.map((v) => v.o.label)).toEqual(['Pre-request script', 'Post-request script']);
    expect(h.document.querySelectorAll('.scripts .cm-host.script-host').length).toBe(2);
    expect(h.document.querySelector('textarea[data-script]')).toBeNull();
    js[0].o.onChange('pw.variables.set("a","1")');
    await sleep(800);
    const last = h.posted.filter((m) => (m as { request?: unknown }).request).at(-1) as { request: { scripts?: Record<string, string> } };
    expect(last.request.scripts).toEqual({ pre: 'pw.variables.set("a","1")', post: 'x()' });
    await h.close();
  });
});
