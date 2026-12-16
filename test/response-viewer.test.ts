import { afterEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { httpRequest, loadWebview, Harness } from './helpers/webview';
import { responseExt } from '../src/http/responseExt';

const resp = (over: Record<string, unknown> = {}) => ({ ok: true, status: 200, statusText: 'OK', timeMs: 5, sizeBytes: 20, headers: [['Content-Type', 'application/json'], ['X-A', '1']], contentType: 'application/json', body: '{"a":{"b":[1,2]}}', binary: false, truncated: false, ...over });
const entry = (r = resp()) => ({ at: 'now', method: 'GET', url: 'u', env: null, tests: null, response: r });

interface FakeViewer { opts: Record<string, unknown>; calls: string[]; destroyed: boolean }
function fakeCM(viewers: FakeViewer[]) {
  (globalThis as unknown as { __pwPre?: (w: unknown) => void }).__pwPre = (w) => {
    (w as Record<string, unknown>).PlainwireBodyEditor = {
      create: () => ({ destroy() {} }),
      createViewer: (_host: unknown, opts: Record<string, unknown>) => {
        const v: FakeViewer = { opts, calls: [], destroyed: false };
        viewers.push(v);
        return {
          foldAll: () => v.calls.push('foldAll'), unfoldAll: () => v.calls.push('unfoldAll'), find: () => v.calls.push('find'),
          setWrap: (on: boolean) => v.calls.push('wrap:' + on), viewState: () => ({ mode: opts.lang }), destroy: () => { v.destroyed = true; },
        };
      },
    };
  };
}
const btn = (h: Harness, label: string) => [...h.document.querySelectorAll('#resp button')].find((b) => b.textContent === label) as unknown as { click(): void; getAttribute(n: string): string } | undefined;

let h: Harness | undefined;
afterEach(async () => { delete (globalThis as unknown as { __pwPre?: unknown }).__pwPre; await h?.close(); h = undefined; });

describe('response body viewer', () => {
  it('Pretty JSON opens the folding viewer; Fold all / Unfold all / Find / Wrap drive it', async () => {
    const viewers: FakeViewer[] = [];
    fakeCM(viewers);
    h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    await h.post({ type: 'response', entry: entry(), history: [], missing: [] });
    expect(viewers).toHaveLength(1);
    expect(viewers[0].opts.lang).toBe('json');
    expect(viewers[0].opts.text).toBe('{\n  "a": {\n    "b": [\n      1,\n      2\n    ]\n  }\n}');
    btn(h, 'Fold all')!.click(); btn(h, 'Unfold all')!.click(); btn(h, 'Find')!.click(); btn(h, 'Wrap')!.click();
    expect(viewers[0].calls).toEqual(['foldAll', 'unfoldAll', 'find', 'wrap:false']);
    expect(btn(h, 'Wrap')!.getAttribute('aria-pressed')).toBe('false');
  });

  it('Raw shows the body as-is without fold buttons; going back to Pretty restores its folds', async () => {
    const viewers: FakeViewer[] = [];
    fakeCM(viewers);
    h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    await h.post({ type: 'response', entry: entry(), history: [], missing: [] });
    btn(h, 'Raw')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(viewers[0].destroyed).toBe(true);
    const raw = viewers[viewers.length - 1];
    expect(raw.opts.text).toBe('{"a":{"b":[1,2]}}');
    expect(raw.opts.lang).toBe('text');
    expect(btn(h, 'Fold all')).toBeUndefined();
    expect(btn(h, 'Find')).toBeDefined();
    btn(h, 'Pretty')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(viewers[viewers.length - 1].opts.viewState).toEqual({ mode: 'json' });
  });

  it('a new response starts unfolded (view state is per response)', async () => {
    const viewers: FakeViewer[] = [];
    fakeCM(viewers);
    h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    await h.post({ type: 'response', entry: entry(), history: [], missing: [] });
    await h.post({ type: 'response', entry: entry(), history: [], missing: [] });
    expect(viewers[1].opts.viewState).toBeUndefined();
  });

  it('XML responses use the xml viewer; without Monaco the fallback still has Wrap, Copy and Save', async () => {
    h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    await h.post({ type: 'response', entry: entry(resp({ contentType: 'application/xml', body: '<a/>' })), history: [], missing: [] });
    expect(btn(h, 'Fold all')).toBeUndefined();
    expect(btn(h, 'Wrap')).toBeDefined();
    btn(h, 'Save...')!.click();
    expect(h.posted.at(-1)).toEqual({ type: 'saveResponse', text: '<a/>', contentType: 'application/xml' });
    btn(h, 'Wrap')!.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.document.querySelector('.resp-body.nowrap')).not.toBeNull();
  });

  it('Copy copies the body as shown; Headers tab has Copy headers', async () => {
    h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    await h.post({ type: 'response', entry: entry(), history: [], missing: [] });
    btn(h, 'Copy')!.click();
    expect((h.posted.at(-1) as { text: string }).text).toContain('\n  "a"');
    const tab = [...h.document.querySelectorAll('#resp .subtabs .st')].find((b) => b.getAttribute('data-tab') === 'headers') as unknown as { click(): void };
    tab.click();
    await new Promise((r) => setTimeout(r, 0));
    btn(h, 'Copy headers')!.click();
    expect(h.posted.at(-1)).toEqual({ type: 'copy', text: 'Content-Type: application/json\nX-A: 1' });
  });

  it('errors and binaries offer no Copy/Save of a body', async () => {
    h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    await h.post({ type: 'response', entry: entry(resp({ binary: true, contentType: 'image/png', body: '' })), history: [], missing: [] });
    expect(btn(h, 'Save...')).toBeUndefined();
  });

  it('responseExt picks the file extension', () => {
    expect(responseExt('application/json; charset=utf-8', '')).toBe('json');
    expect(responseExt('text/html', '')).toBe('html');
    expect(responseExt('application/xml', '')).toBe('xml');
    expect(responseExt('text/plain', '[1]')).toBe('json');
    expect(responseExt('text/plain', 'hi')).toBe('txt');
  });

  it('the Monaco viewer is read-only with always-visible fold arrows', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'src/webview/bodyEditor.ts'), 'utf8');
    const v = src.slice(src.indexOf('export function createViewer'));
    expect(v).toContain('readOnly: true');
    expect(v).toContain("showFoldingControls: 'always'");
    expect(v).toContain("'editor.foldAll'");
    expect(v).toContain("'editor.unfoldAll'");
  });
});
