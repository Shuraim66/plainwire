import { describe, expect, it } from 'vitest';
import { normalizeRequest, serializeRequest } from '../src/model/schema';
import { httpRequest, loadWebview } from './helpers/webview';

type El = { textContent: string | null; value: string; title: string; click(): void; dispatchEvent(e: unknown): boolean };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const form = [
  { name: 'meta', value: '{"a":1}', description: 'json metadata' },
  { name: 'upload', value: 'very/long/path/to/some/deeply/nested/folder/with/a/big-file-name.png', type: 'file', contentType: 'image/png' },
];

describe('multipart form-data table', () => {
  it('Postman-style columns, labeled Content-Type, full path in value and tooltip', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ method: 'POST', body: { type: 'form-data', form } }), file: 'a.json' });
    const tab = [...h.document.querySelectorAll('.subtabs .st')].find((b) => b.getAttribute('data-tab') === 'body') as unknown as El;
    tab.click();
    await sleep(0);
    const heads = [...h.document.querySelectorAll('table.form-data thead th')].map((x) => x.textContent).filter(Boolean);
    expect(heads).toEqual(['Key', 'Type', 'Value', 'Content-Type', 'Description']);
    const path = h.document.querySelector('table.form-data input[aria-label="File path"]') as unknown as El;
    expect(path.value).toBe(form[1].value);
    expect(path.title).toBe(form[1].value);
    const ct = h.document.querySelector('table.form-data input[aria-label="Part Content-Type"]') as unknown as El;
    expect(ct.value).toBe('image/png');
    expect(ct.title).toMatch(/auto: detected from the file extension/);
    expect(h.text()).toContain('text (none sent)');
    const desc = h.document.querySelector('table.form-data input[aria-label="Description (not sent)"]') as unknown as El;
    expect(desc.value).toBe('json metadata');
    await h.close();
  });

  it('description round-trips in the request file (form-data only)', () => {
    const r = normalizeRequest(httpRequest({ method: 'POST', body: { type: 'form-data', form } }));
    expect(JSON.parse(serializeRequest(r)).body.form[0].description).toBe('json metadata');
  });

  it('switching body type clears a stale pre-send file error', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ method: 'POST', body: { type: 'form-data', form: [{ name: 'f', value: '', type: 'file' }] } }), file: 'a.json' });
    await h.post({ type: 'response', entry: { at: 't', method: 'POST', url: 'u', env: null, tests: null, response: { status: 0, statusText: '', timeMs: 0, headers: [], body: '', sizeBytes: 0, error: 'File upload: no file chosen. Nothing was sent.' } }, history: [], missing: [] });
    expect(h.document.getElementById('resp')!.textContent).toContain('no file chosen');
    const tab = [...h.document.querySelectorAll('.subtabs .st')].find((b) => b.getAttribute('data-tab') === 'body') as unknown as El;
    tab.click();
    await sleep(0);
    const fileBtn = [...h.document.querySelectorAll('.seg button')].find((b) => b.textContent === 'File') as unknown as El;
    fileBtn.click();
    await sleep(0);
    expect(h.document.getElementById('resp')!.textContent).not.toContain('no file chosen');
    await h.close();
  });
});
