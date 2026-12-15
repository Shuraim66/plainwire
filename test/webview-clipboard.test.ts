// @vitest-environment happy-dom
// Paste / copy / cut in the Monaco editors go through the extension host
// (vscode.env.clipboard) because the webview iframe cannot use the OS clipboard.
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadWebview } from './helpers/webview';

/* eslint-disable @typescript-eslint/no-explicit-any */
let BE: typeof import('../src/webview/bodyEditor');
beforeAll(async () => {
  (HTMLCanvasElement.prototype as any).getContext = () => new Proxy({ measureText: (t: string) => ({ width: t.length * 7 }) } as any, { get: (o, k) => (k in o ? o[k] : () => ({ data: [] })), set: () => true });
  (window as any).matchMedia ??= () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  BE = await import('../src/webview/bodyEditor');
});

const views: any[] = [];
afterEach(() => { for (const v of views.splice(0)) v.destroy(); BE.setClipboardBridge(undefined); });

function make(doc: string, mode = 'json') {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const changes: string[] = [];
  const view = BE.create(host, { doc, mode, label: 'Body', onChange: (v: string) => changes.push(v) } as any);
  views.push(view);
  return { view, host, ed: view.editor, changes };
}
function fakeHost(initial = '') {
  const h = { clip: initial, reads: 0, writes: [] as string[] };
  BE.setClipboardBridge({ read: async () => { h.reads++; return h.clip; }, write: (t: string) => { h.writes.push(t); h.clip = t; } });
  return h;
}
const run = (ed: any, id: string) => ed.getAction(id).run();

describe('Monaco clipboard via the extension host', () => {
  it('registers Cut / Copy / Paste with Ctrl/Cmd+X/C/V and Ctrl+Shift+V (context menu group)', () => {
    const { ed } = make('{}');
    for (const id of ['plainwire.cut', 'plainwire.copy', 'plainwire.paste']) expect(ed.getAction(id), id).toBeTruthy();
    // Monaco's own clipboard contribution (navigator.clipboard / execCommand) is not bundled.
    expect(ed.getAction('editor.action.clipboardPasteAction')).toBeFalsy();
  });

  it('paste inserts multi-line host text replacing the selection, as ONE undo step', async () => {
    const h = fakeHost('"a": 1,\n  "b": 2');
    const { ed, view } = make('{\n  XXX\n}');
    ed.setSelection({ startLineNumber: 2, startColumn: 3, endLineNumber: 2, endColumn: 6 });
    await run(ed, 'plainwire.paste');
    expect(h.reads).toBe(1);
    expect(BE.getText(view)).toBe('{\n  "a": 1,\n  "b": 2\n}');
    ed.trigger('test', 'undo', null);
    expect(BE.getText(view)).toBe('{\n  XXX\n}');
  });

  it('paste at a collapsed cursor inserts there', async () => {
    fakeHost('Z');
    const { ed, view } = make('ab');
    ed.setPosition({ lineNumber: 1, column: 2 });
    await run(ed, 'plainwire.paste');
    expect(BE.getText(view)).toBe('aZb');
  });

  it('copy writes the selection to the host clipboard; cut also removes it (one undo step)', async () => {
    const h = fakeHost();
    const { ed, view } = make('hello world');
    ed.setSelection({ startLineNumber: 1, startColumn: 7, endLineNumber: 1, endColumn: 12 });
    await run(ed, 'plainwire.copy');
    expect(h.writes).toEqual(['world']);
    expect(BE.getText(view)).toBe('hello world');
    await run(ed, 'plainwire.cut');
    expect(h.writes).toEqual(['world', 'world']);
    expect(BE.getText(view)).toBe('hello ');
    ed.trigger('test', 'undo', null);
    expect(BE.getText(view)).toBe('hello world');
  });

  it('copy with an empty selection copies the whole line (Monaco default)', async () => {
    const h = fakeHost();
    const { ed } = make('one\ntwo');
    ed.setPosition({ lineNumber: 1, column: 2 });
    await run(ed, 'plainwire.copy');
    expect(h.writes).toEqual(['one\n']);
  });

  // Monaco's own paste listener sits on its textarea; a spy there shows whether the event reaches it.
  function nativePaste(host: HTMLElement) {
    const ta = host.querySelector('textarea')!;
    let reached = false;
    ta.addEventListener('paste', () => { reached = true; });
    const ev = new Event('paste', { bubbles: true, cancelable: true });
    ta.dispatchEvent(ev);
    return { reached, prevented: ev.defaultPrevented };
  }

  it('a native paste event right after a host paste is suppressed (no double paste)', async () => {
    fakeHost('X');
    const { ed, view, host } = make('');
    await run(ed, 'plainwire.paste');
    expect(nativePaste(host)).toEqual({ reached: false, prevented: true });
    expect(BE.getText(view)).toBe('X');
  });

  it('a native paste event with no host paste is left to Monaco (fallback)', () => {
    fakeHost('X');
    const { host } = make('');
    expect(nativePaste(host).reached).toBe(true);
  });

  it('a host paste that resolves after a native paste for the same gesture does not insert again', async () => {
    let release!: (t: string) => void;
    BE.setClipboardBridge({ read: () => new Promise<string>((r) => { release = r; }), write: () => {} });
    const { ed, view, host } = make('');
    const p = run(ed, 'plainwire.paste');
    await new Promise((r) => setTimeout(r, 2));
    nativePaste(host);
    release('X');
    await p;
    expect(BE.getText(view)).toBe('');
  });

  it('applies to every editor instance (GraphQL query, variables, gRPC message all use create())', async () => {
    fakeHost('q');
    const a = make('', 'graphql'), b = make('', 'json');
    await run(a.ed, 'plainwire.paste');
    await run(b.ed, 'plainwire.paste');
    expect(BE.getText(a.view)).toBe('q');
    expect(BE.getText(b.view)).toBe('q');
  });
});

describe('editor.js clipboard bridge round-trip', () => {
  it('read posts clipboardRead and resolves with the host clipboardText reply; write posts copy', async () => {
    let bridge: any;
    const hn = await loadWebviewWith((w) => { w.PlainwireBodyEditor = { setClipboardBridge: (b: any) => { bridge = b; }, create: () => ({ destroy() {} }) }; });
    expect(bridge).toBeTruthy();
    const p = bridge.read();
    const req = hn.posted.find((m) => m.type === 'clipboardRead')!;
    expect(typeof req.id).toBe('number');
    await hn.post({ type: 'clipboardText', id: req.id, text: 'line1\nline2' });
    await expect(p).resolves.toBe('line1\nline2');
    bridge.write('copied');
    expect(hn.posted).toContainEqual({ type: 'copy', text: 'copied' });
    await hn.close();
  });
});

async function loadWebviewWith(pre: (w: any) => void) {
  const orig = (globalThis as any).__pwPre;
  (globalThis as any).__pwPre = pre;
  try { return await loadWebview(); } finally { (globalThis as any).__pwPre = orig; }
}
