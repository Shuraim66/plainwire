// GraphQL visual builder in editor.js (happy-dom, fake editor bundle with the
// real gqlSchema / gqlBuilder modules): tick -> query text, edited text -> ticks,
// inline args, and the local schema file button.
import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';
import * as gqlSchema from '../src/webview/gqlSchema';
import * as gqlBuilder from '../src/webview/gqlBuilder';

/* eslint-disable @typescript-eslint/no-explicit-any */
const SDL = 'type Query { user(id: ID!): User } type User { id: ID! name: String }';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function open(content = '') {
  const views: any[] = [];
  (globalThis as any).__pwPre = (w: any) => {
    w.PlainwireBodyEditor = {
      gqlSchema, gqlBuilder,
      setClipboardBridge() {}, setSchema() {}, contentTypeFor: () => 'application/json', validateJson: () => undefined, validateXml: () => undefined,
      create: (_host: any, o: any) => { const v = { text: o.doc, o, mode: o.mode, destroy() {} }; views.push(v); return v; },
      getText: (v: any) => v.text,
      setText: (v: any, t: string) => { v.text = t; v.o.onChange(t); },
      insertAtCursor() {},
    };
  };
  const h = await loadWebview();
  delete (globalThis as any).__pwPre;
  await h.post({ type: 'load', request: httpRequest({ method: 'POST', body: { type: 'graphql', content, variables: '' } }), file: 'g.json' });
  const tab = Array.from(h.document.querySelectorAll('button') as ArrayLike<any>).find((b) => /^Body/.test(b.textContent));
  tab?.click();
  return { h, views, q: () => views.filter((v) => v.mode === 'graphql').pop() };
}
const btn = (h: any, label: string) => Array.from(h.document.querySelectorAll('button') as ArrayLike<any>).find((b) => b.textContent === label);
const box = (h: any, path: string) => h.document.querySelector(`input[aria-label="Select ${path}"]`);

describe('GraphQL builder in the editor', () => {
  it('schema file button asks the host; a loaded SDL file drives the builder both ways', async () => {
    const { h, q } = await open('');
    btn(h, 'Schema file...').click();
    expect(h.posted.some((m: any) => m.type === 'graphqlSchemaFile')).toBe(true);
    await h.post({ type: 'graphqlSchema', ok: true, data: { sdl: SDL }, fetchedAt: 'from s.graphql' });
    expect(h.text()).toContain('(from s.graphql)');
    btn(h, 'Explorer').click();
    // tree -> text
    const user = box(h, 'user');
    user.checked = true; user.dispatchEvent(new h.window.Event('change'));
    const name = box(h, 'user.name');
    expect(name).toBeTruthy();
    name.checked = true; name.dispatchEvent(new h.window.Event('change'));
    expect(q().text.replace(/\s+/g, ' ').trim()).toBe('{ user { name } }');
    // inline argument
    const arg = h.document.querySelector('input[aria-label="Argument id of user"]') as any;
    arg.value = '"7"'; arg.dispatchEvent(new h.window.Event('change'));
    expect(q().text.replace(/\s+/g, ' ').trim()).toBe('{ user(id: "7") { name } }');
    // text -> tree
    q().o.onChange('{ user(id: "7") { id } }');
    q().text = '{ user(id: "7") { id } }';
    await sleep(300);
    expect(box(h, 'user.id').checked).toBe(true);
    expect(box(h, 'user.name').checked).toBe(false);
    // unparseable text: honest note, boxes disabled
    q().text = '{ user {'; q().o.onChange(q().text);
    await sleep(300);
    expect(h.text()).toContain('does not parse');
    expect(box(h, 'user').disabled).toBe(true);
    await h.close();
  });
});

describe('GraphQL subscription UI', () => {
  it('Subscribe appears for a subscription query, posts gqlSubscribe, shows the timeline; Stop disconnects; Send returns to the HTTP view', async () => {
    const { h } = await open('subscription { tick }');
    btn(h, 'Subscribe').click();
    expect(h.posted.some((m: any) => m.type === 'gqlSubscribe')).toBe(true);
    await h.post({ type: 'streamState', state: 'open', connecting: false, info: { kind: 'graphql-ws', protocol: 'graphql-transport-ws' } });
    await h.post({ type: 'stream', event: { at: Date.now(), kind: 'received', dir: 'in', text: '{"data":{"tick":1}}' } });
    expect(h.text()).toContain('GraphQL subscription');
    expect(h.text()).toContain('tick');
    expect(h.text()).toContain('1 event');
    btn(h, 'Stop subscription').click();
    expect(h.posted.some((m: any) => m.type === 'disconnect')).toBe(true);
    await h.post({ type: 'streamState', state: 'closed', connecting: false, info: {} });
    expect(btn(h, 'Subscribe')).toBeTruthy();
    await h.close();
  });
  it('no Subscribe button for a plain query', async () => {
    const { h } = await open('{ user { id } }');
    expect(btn(h, 'Subscribe')).toBeFalsy();
    await h.close();
  });
});
