/** Loads media/editor.js in happy-dom (no Monaco bundle: textarea fallback) for webview regression tests. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { Window } from 'happy-dom';

export interface Harness {
  window: Window;
  document: Window['document'];
  posted: Record<string, unknown>[];
  post(msg: Record<string, unknown>): Promise<void>;
  text(): string;
  close(): Promise<void>;
}

export async function loadWebview(script = 'editor.js'): Promise<Harness> {
  const window = new Window({ url: 'https://webview.test/', settings: { disableJavaScriptFileLoading: true, disableCSSFileLoading: true } });
  const posted: Record<string, unknown>[] = [];
  let state: unknown;
  const w = window as unknown as Record<string, unknown>;
  w.acquireVsCodeApi = () => ({ postMessage: (m: Record<string, unknown>) => posted.push(m), getState: () => state, setState: (s: unknown) => { state = s; } });
  w.ResizeObserver = class { observe() {} disconnect() {} };
  window.document.body.innerHTML = '<div id="app"></div>';
  (globalThis as unknown as { __pwPre?: (w: unknown) => void }).__pwPre?.(window);
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'media', script), 'utf8');
  window.eval(src);
  const post = async (data: Record<string, unknown>) => {
    window.dispatchEvent(new window.MessageEvent('message', { data }));
    await new Promise((r) => setTimeout(r, 0));
  };
  return { window, document: window.document, posted, post, text: () => window.document.body.textContent ?? '', close: () => window.happyDOM.close() };
}

export function httpRequest(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: 'request', version: 1, name: 'r', method: 'GET', url: 'http://localhost/x', params: [], headers: [], body: { type: 'none' }, auth: { type: 'none' }, ...over };
}
