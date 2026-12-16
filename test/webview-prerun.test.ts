import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';

type El = { value: string; checked: boolean; click(): void; dispatchEvent(e: unknown): boolean; textContent: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('Pre-run tab', () => {
  it('lists steps, edits conditions, keeps incomplete rows out of the file, toggles Clear cookies', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ preRun: { steps: [{ request: 'auth/login.json', condition: 'once' }] } }), file: 'a.json', preRunTargets: ['auth/login.json', 'b.json'] });
    const tab = [...h.document.querySelectorAll('.subtabs .st')].find((b) => b.getAttribute('data-tab') === 'prerun') as unknown as El;
    expect(tab.textContent).toContain('1');
    tab.click();
    await sleep(0);
    const q = (sel: string) => h.document.querySelector(sel) as unknown as El;
    const qa = (sel: string) => [...h.document.querySelectorAll(sel)] as unknown as El[];
    expect(q('input[data-prerun="request"]').value).toBe('auth/login.json');
    expect(q('select[data-prerun="condition"]').value).toBe('once');
    expect(h.document.querySelectorAll('#prerun-targets option').length).toBe(2);
    const last = () => (h.posted.filter((m) => (m as { request?: unknown }).request).at(-1) as { request: { preRun?: unknown } }).request.preRun;

    // Switch to "When variable is value": the row is incomplete until a variable name is typed.
    const cond = q('select[data-prerun="condition"]');
    cond.value = 'varEquals';
    cond.dispatchEvent(new h.window.Event('change'));
    await sleep(0);
    expect(q('[data-prerun="incomplete"]')).toBeTruthy();
    const v = q('input[data-prerun="variable"]');
    v.value = 'mode';
    v.dispatchEvent(new h.window.Event('input'));
    const val = q('input[data-prerun="value"]');
    val.value = 'fresh';
    val.dispatchEvent(new h.window.Event('input'));
    // Add a second row and make it "every X minutes".
    q('button[data-prerun="add"]').click();
    await sleep(0);
    const conds = qa('select[data-prerun="condition"]');
    conds[1].value = 'everyMins';
    conds[1].dispatchEvent(new h.window.Event('change'));
    await sleep(0);
    const clear = q('input[data-prerun="clearCookies"]');
    clear.checked = true;
    clear.dispatchEvent(new h.window.Event('change'));
    await sleep(800);
    expect(last()).toEqual({ clearCookies: true, steps: [{ request: 'auth/login.json', condition: 'varEquals', variable: 'mode', value: 'fresh' }, { request: 'auth/login.json', condition: 'everyMins', minutes: 10 }] });

    // varEmpty, then remove everything: preRun disappears from the file.
    const c0 = qa('select[data-prerun="condition"]')[0];
    c0.value = 'varEmpty';
    c0.dispatchEvent(new h.window.Event('change'));
    await sleep(0);
    expect(h.text()).toContain('is empty');
    for (const b of qa('button[data-prerun="remove"]').reverse()) { b.click(); await sleep(0); }
    const clear2 = q('input[data-prerun="clearCookies"]');
    clear2.checked = false;
    clear2.dispatchEvent(new h.window.Event('change'));
    await sleep(800);
    expect(last()).toBeUndefined();
    await h.close();
  });

  it('shows the pre-run summary in the response bar', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    await h.post({ type: 'response', entry: { at: 'now', method: 'GET', url: 'http://localhost/x', env: null, tests: null, preRun: 'pre-run: ran auth/login.json (200)', response: { ok: true, status: 200, statusText: 'OK', timeMs: 1, sizeBytes: 2, headers: [], contentType: 'application/json', body: '{}', binary: false, truncated: false } }, history: [], missing: [] });
    expect(h.document.querySelector('.prerun-note')?.textContent).toBe('pre-run: ran auth/login.json (200)');
    await h.close();
  });
});
