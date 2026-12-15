import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';

type El = { textContent: string | null; value: string; hidden: boolean; click(): void; dispatchEvent(e: unknown): boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('webview: unresolved variables offer the add-variable flow', () => {
  it('each unresolved {{var}} under the URL is a button posting addVariable', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ url: '{{baseUrl}}/x/{{TOKEN}}' }), file: 'a.json' });
    await h.post({ type: 'vars', info: [{ name: 'baseUrl', resolved: true, preview: 'http://h' }, { name: 'TOKEN', resolved: false }], line: '1 unresolved variable: TOKEN' });
    const btn = h.document.querySelector('#varline .var-add') as unknown as El;
    expect(btn.textContent).toBe('{{TOKEN}}');
    btn.click();
    expect(h.posted).toContainEqual({ type: 'addVariable', name: 'TOKEN' });
    await h.close();
  });
});

describe('webview: Params tab path params', () => {
  it('lists {{names}} from the URL path (not the base URL), saves a per-request value', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ url: '{{baseUrl}}/users/{{id}}?x={{q}}' }), file: 'a.json' });
    const box = h.document.querySelector('.path-box') as unknown as El;
    expect(box.hidden).toBe(false);
    expect(box.textContent).toContain('Path params');
    const cells = [...h.document.querySelectorAll('.path-params tbody td.mono')].map((x) => x.textContent);
    expect(cells).toEqual(['id']);
    const input = h.document.querySelector('.path-params input') as unknown as El;
    input.value = '42';
    input.dispatchEvent(new h.window.Event('input'));
    await sleep(450);
    const save = h.posted.filter((m) => m.type === 'save').pop() as { request: { pathParams: unknown } };
    expect(save.request.pathParams).toEqual([{ name: 'id', value: '42' }]);
    // the covered {{id}} is no longer reported to the extension as a variable to resolve
    const vars = h.posted.filter((m) => m.type === 'vars').pop() as { names: string[] };
    expect(vars.names).not.toContain('id');
    await h.close();
  });
  it('hidden when the URL has no path variables', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ url: 'http://h/a' }), file: 'a.json' });
    expect((h.document.querySelector('.path-box') as unknown as El).hidden).toBe(true);
    await h.close();
  });
});
