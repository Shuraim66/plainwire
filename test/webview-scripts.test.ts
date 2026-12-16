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
