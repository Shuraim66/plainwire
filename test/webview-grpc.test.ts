// gRPC UX (Window 1 item 5): method dropdown in row 1, auto-load on open and
// target change (debounced), Refresh in any state, Service definition section.
import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';

/* eslint-disable @typescript-eslint/no-explicit-any */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const AUTO = 700;
const grpcReq = (over: Record<string, unknown> = {}) => httpRequest({ protocol: 'grpc', url: 'grpc://127.0.0.1:50051', grpc: { service: '', method: '' }, body: { type: 'json', content: '{}' }, ...over });
const describes = (h: any) => h.posted.filter((m: any) => m.type === 'grpcDescribe');
const METHODS = [
  { service: 'helloworld.Greeter', method: 'SayHello', kind: 'unary' },
  { service: 'helloworld.Greeter', method: 'StreamHellos', kind: 'server-streaming' },
  { service: 'helloworld.Greeter', method: 'Chat', kind: 'bidi-streaming' },
  { service: 'other.Svc', method: 'Ping', kind: 'unary' },
];

async function open(over: Record<string, unknown> = {}) {
  const h = await loadWebview();
  await h.post({ type: 'load', request: grpcReq(over), file: 'g.json' });
  return h;
}

describe('gRPC editor', () => {
  it('auto-loads methods on open (debounced, no prompt: auto flag) and fills the row-1 dropdown', async () => {
    const h = await open();
    expect(describes(h)).toHaveLength(0);
    await sleep(AUTO);
    const d = describes(h);
    expect(d).toHaveLength(1);
    expect(d[0]).toMatchObject({ auto: true, seq: 1 });
    await h.post({ type: 'grpcMethods', seq: 1, methods: METHODS, source: 'server reflection', warnings: [] });
    const sel = h.document.querySelector('.urlbar select#grpc-method') as any;
    expect(sel).toBeTruthy();
    const groups = Array.from(sel.querySelectorAll('optgroup') as ArrayLike<any>).map((g) => g.getAttribute('label'));
    expect(groups).toEqual(['helloworld.Greeter', 'other.Svc']);
    const chat = Array.from(sel.querySelectorAll('option') as ArrayLike<any>).find((o) => o.value === 'helloworld.Greeter/Chat');
    expect(chat.disabled).toBe(false);
    expect(chat.getAttribute('title')).toBe('bidi-streaming');
    expect(sel.innerHTML).not.toMatch(/not supported/i);
    sel.value = 'helloworld.Greeter/SayHello';
    sel.dispatchEvent(new h.window.Event('change'));
    const saved = h.posted.filter((m) => m.type === 'save').pop() as any;
    expect(saved.request.grpc).toMatchObject({ service: 'helloworld.Greeter', method: 'SayHello' });
    await h.close();
  });

  it('Refresh works after an error (e.g. DEADLINE_EXCEEDED) and while loading; stale replies are ignored', async () => {
    const h = await open();
    await sleep(AUTO);
    await h.post({ type: 'grpcMethods', seq: 1, error: '4 DEADLINE_EXCEEDED: Deadline exceeded' });
    h.document.querySelector('.subtabs [data-tab="grpc"]')!.dispatchEvent(new h.window.Event('click'));
    expect(h.text()).toContain('DEADLINE_EXCEEDED');
    const btn = () => h.document.getElementById('grpc-refresh') as any;
    expect(btn().disabled).toBe(false);
    btn().click();
    expect(describes(h).at(-1)).toMatchObject({ auto: false, seq: 2 });
    // still loading: Refresh stays usable and supersedes
    expect(btn().disabled).toBe(false);
    btn().click();
    expect(describes(h).at(-1)).toMatchObject({ seq: 3 });
    await h.post({ type: 'grpcMethods', seq: 2, error: 'old' });
    expect(h.document.getElementById('grpc-status')!.textContent).toMatch(/Loading/);
    await h.post({ type: 'grpcMethods', seq: 3, methods: METHODS, source: 'server reflection' });
    expect(h.document.getElementById('grpc-status')!.textContent).toBe('4 methods from server reflection.');
    await h.close();
  });

  it('the row-1 dropdown offers Refresh too (any state)', async () => {
    const h = await open();
    await sleep(AUTO);
    await h.post({ type: 'grpcMethods', seq: 1, error: 'UNAVAILABLE' });
    const sel = h.document.querySelector('#grpc-method') as any;
    sel.value = '__refresh__';
    sel.dispatchEvent(new h.window.Event('change'));
    expect(describes(h).at(-1)).toMatchObject({ auto: false, seq: 2 });
    await h.close();
  });

  it('untrusted host: auto-load does not prompt; status asks for a manual Refresh', async () => {
    const h = await open();
    await sleep(AUTO);
    await h.post({ type: 'grpcMethods', seq: 1, needsConfirm: true });
    h.document.querySelector('.subtabs [data-tab="grpc"]')!.dispatchEvent(new h.window.Event('click'));
    expect(h.document.getElementById('grpc-status')!.textContent).toMatch(/Press Refresh/);
    await h.close();
  });

  it('target change re-loads once after the debounce; same target does not repeat', async () => {
    const h = await open();
    await sleep(AUTO);
    await h.post({ type: 'grpcMethods', seq: 1, methods: METHODS });
    const url = h.document.getElementById('url') as any;
    for (const v of ['grpc://127.0.0.1:5', 'grpc://127.0.0.1:50', 'grpc://127.0.0.1:50052']) { url.value = v; url.dispatchEvent(new h.window.Event('input')); await sleep(50); }
    await sleep(AUTO);
    expect(describes(h)).toHaveLength(2);
    expect(describes(h)[1].request.url).toBe('grpc://127.0.0.1:50052');
    // a save echo (load of the same file) does not trigger another load
    await h.post({ type: 'load', request: grpcReq({ url: 'grpc://127.0.0.1:50052' }), file: 'g.json' });
    await sleep(AUTO);
    expect(describes(h)).toHaveLength(2);
    await h.close();
  });

  it('proto files / import paths live in a "Service definition" section, not the main form', async () => {
    const h = await open();
    h.document.querySelector('.subtabs [data-tab="grpc"]')!.dispatchEvent(new h.window.Event('click'));
    const def = h.document.querySelector('details.grpc-def') as any;
    expect(def.querySelector('summary').textContent).toContain('Service definition');
    for (const l of ['Proto files', 'Import paths', 'Service', 'Method']) expect(def.querySelector(`input[aria-label="${l}"]`), l).toBeTruthy();
    const main = h.document.querySelector('.pane .pane-body') as any;
    const outside = Array.from(main.querySelectorAll('input') as ArrayLike<any>).filter((i) => !i.closest('details'));
    expect(outside).toHaveLength(0);
    expect(def.open).toBe(false);
    await h.close();
  });

  it('proto-file flow still works: editing proto files saves and auto-loads from them', async () => {
    const h = await open();
    await sleep(AUTO);
    await h.post({ type: 'grpcMethods', seq: 1, methods: [] });
    h.document.querySelector('.subtabs [data-tab="grpc"]')!.dispatchEvent(new h.window.Event('click'));
    const pf = h.document.querySelector('details.grpc-def input[aria-label="Proto files"]') as any;
    pf.value = 'protos/greeter.proto';
    pf.dispatchEvent(new h.window.Event('input'));
    await sleep(AUTO);
    const last = describes(h).at(-1);
    expect(last.request.grpc.protoFiles).toEqual(['protos/greeter.proto']);
    expect(describes(h)).toHaveLength(2);
    await h.close();
  });
});

describe('gRPC auto-load after switching protocol', () => {
  it('switching an HTTP request to gRPC loads methods once the URL is set', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ url: 'grpc://127.0.0.1:50051' }), file: 'x.json' });
    const sel = h.document.querySelector('.urlbar select.proto') as any;
    sel.value = 'grpc';
    sel.dispatchEvent(new h.window.Event('change'));
    await sleep(AUTO);
    expect(describes(h)).toHaveLength(1);
    expect(describes(h)[0].auto).toBe(true);
    await h.close();
  });
});

describe('gRPC client / bidi streaming controls', () => {
  it('client- and bidi-streaming methods are selectable; Invoke connects, then Send / End stream drive the open call', async () => {
    const h = await open({ body: { type: 'json', content: '{"text":"hi"}' } });
    await sleep(AUTO);
    const methods = [...METHODS, { service: 'helloworld.Greeter', method: 'Upload', kind: 'client-streaming' }];
    await h.post({ type: 'grpcMethods', seq: 1, methods, source: 'server reflection' });
    const sel = () => h.document.querySelector('#grpc-method') as any;
    for (const name of ['Chat', 'Upload']) {
      const opt = Array.from(sel().querySelectorAll('option') as ArrayLike<any>).find((o) => o.value === `helloworld.Greeter/${name}`);
      expect(opt.disabled, name).toBe(false);
      expect(opt.getAttribute('title') || '', name).not.toMatch(/not supported/i);
    }
    sel().value = 'helloworld.Greeter/Chat';
    sel().dispatchEvent(new h.window.Event('change'));
    expect((h.posted.filter((m: any) => m.type === 'save').pop() as any).request.grpc).toMatchObject({ service: 'helloworld.Greeter', method: 'Chat' });
    expect(sel().value).toBe('helloworld.Greeter/Chat');
    const invoke = [...h.document.querySelectorAll('button')].find((b) => b.textContent === 'Invoke') as any;
    invoke.click();
    const conn = h.posted.filter((m: any) => m.type === 'connect').pop() as any;
    expect(conn.request.grpc).toMatchObject({ service: 'helloworld.Greeter', method: 'Chat' });
    await h.post({ type: 'streamState', state: 'open', connecting: false, info: { kind: 'grpc', clientStreaming: true } });
    (h.document.querySelector('[data-grpc="write"]') as any).click();
    (h.document.querySelector('[data-grpc="write"]') as any).click();
    (h.document.querySelector('[data-grpc="end"]') as any).click();
    expect(h.posted.filter((m: any) => m.type === 'grpcWrite')).toHaveLength(2);
    expect(h.posted.filter((m: any) => m.type === 'grpcEnd')).toHaveLength(1);
    await h.close();
  });

  it('open client stream: Send posts grpcWrite with the Message, End stream posts grpcEnd; unary call shows only Cancel', async () => {
    const h = await open({ grpc: { service: 'helloworld.Greeter', method: 'Chat' }, body: { type: 'json', content: '{"to":5}' } });
    await h.post({ type: 'streamState', state: 'open', connecting: false, info: { kind: 'grpc', clientStreaming: true } });
    const btn = (sel: string) => h.document.querySelector(sel) as any;
    expect(btn('[data-grpc="write"]')).toBeTruthy();
    btn('[data-grpc="write"]').click();
    btn('[data-grpc="end"]').click();
    expect(h.posted.filter((m: any) => m.type === 'grpcWrite')).toEqual([{ type: 'grpcWrite', text: '{"to":5}' }]);
    expect(h.posted.some((m: any) => m.type === 'grpcEnd')).toBe(true);
    await h.post({ type: 'streamState', state: 'open', connecting: false, info: { kind: 'grpc' } });
    expect(btn('[data-grpc="write"]')).toBeNull();
    expect(h.text()).toContain('Cancel');
    await h.close();
  });
});

describe('gRPC tab extras', () => {
  it('compression select saves grpc.compression; Health check posts grpcHealth; Copy as grpcurl is offered', async () => {
    const h = await open({ grpc: { service: 'demo.Greeter', method: 'SayHello' } });
    const tab = [...h.document.querySelectorAll('.subtabs .st')].find((b) => b.getAttribute('data-tab') === 'grpc') as any;
    tab.click();
    await sleep(0);
    const sel = h.document.querySelector('select[data-grpc="compression"]') as any;
    sel.value = 'gzip';
    sel.dispatchEvent(new h.window.Event('change'));
    (h.document.querySelector('[data-grpc="health"]') as any).click();
    await sleep(800);
    const saves = h.posted.filter((m: any) => m.request && m.type === 'save');
    expect((saves.at(-1) as any).request.grpc.compression).toBe('gzip');
    expect(h.posted.some((m: any) => m.type === 'grpcHealth')).toBe(true);
    expect(h.document.body.innerHTML).toContain('Copy as grpcurl');
    await h.close();
  });
});
