// Regression: DOM append()/replaceChildren() turn a null argument into a literal
// "null" text node (the Load panel showed "nullnull" before a run started).
import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';

/* eslint-disable @typescript-eslint/no-explicit-any */
function nullTextNodes(doc: any): string[] {
  const out: string[] = [];
  const walk = (n: any) => {
    for (const c of Array.from(n.childNodes as ArrayLike<any>)) {
      if (c.nodeType === 3 && /^(null|undefined)+$/.test(c.data)) out.push(c.parentNode?.className || c.parentNode?.tagName);
      walk(c);
    }
  };
  walk(doc.body);
  return out;
}
const caps = { maxVus: 1000, minDurationSeconds: 1, maxDurationSeconds: 600, maxRps: 1000, maxRequests: 1000000 };

describe('no literal null/undefined text in initial renders', () => {
  it('load panel before init and before a run', async () => {
    const h = await loadWebview('load.js');
    expect(nullTextNodes(h.document)).toEqual([]);
    await h.post({ type: 'init', title: 'orders', env: null, requests: 2, skipped: 0, caps });
    expect(nullTextNodes(h.document)).toEqual([]);
    expect(h.text()).not.toMatch(/null/);
    await h.close();
  });

  it.each(['http', 'graphql', 'websocket', 'sse', 'socketio', 'grpc'])('request editor, %s, every tab', async (protocol) => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ protocol, ...(protocol === 'grpc' ? { grpc: { service: '', method: '' } } : {}) }), file: 'a.json' });
    expect(nullTextNodes(h.document)).toEqual([]);
    const tabs = Array.from(h.document.querySelectorAll('.subtabs button[data-tab], .subtabs .tab') as ArrayLike<any>);
    for (const t of tabs) { t.click(); expect(nullTextNodes(h.document), t.textContent).toEqual([]); }
    await h.close();
  });
});
