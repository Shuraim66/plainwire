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
    // The explorer is open by default once a schema is loaded.
    expect(btn(h, 'Hide explorer')).toBeTruthy();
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

describe('GraphQL builder: variables, fragments, aliases, comments (webview)', () => {
  async function withSchema(content: string) {
    const o = await open(content);
    await o.h.post({ type: 'graphqlSchema', ok: true, data: { sdl: SDL }, fetchedAt: 'from s.graphql' });
    return o;
  }
  it('a $var argument is declared with the schema type and added to Variables (JSON)', async () => {
    const { h, q, views } = await withSchema('# keep me\n{ user { id } }');
    const arg = h.document.querySelector('input[aria-label="Argument id of user"]') as any;
    arg.value = '$uid'; arg.dispatchEvent(new h.window.Event('change'));
    expect(q().text).toBe('# keep me\nquery($uid: ID!) { user(id: $uid) { id } }');
    const vars = views.filter((v) => v.mode === 'json').pop();
    expect(JSON.parse(vars.text)).toEqual({ uid: null });
    await h.close();
  });
  it('fields from a fragment are ticked, read-only and labelled; aliases are shown', async () => {
    const { h } = await withSchema('{ me: user(id: 1) { ...F } } fragment F on User { name }');
    const user = box(h, 'user');
    expect(user.checked).toBe(true);
    expect(h.text()).toContain('as me');
    const ex = Array.from(h.document.querySelectorAll('button[aria-label="Expand user"]') as ArrayLike<any>)[0];
    ex.click();
    const name = box(h, 'user.name');
    expect(name.checked).toBe(true);
    expect(name.disabled).toBe(true);
    expect(h.text()).toContain('via F');
    await h.close();
  });
});

describe('GraphQL schema file path (webview)', () => {
  it('a schema loaded from a file stores its path on the request and saves it', async () => {
    const { h } = await open('{ user { id } }');
    await h.post({ type: 'graphqlSchema', ok: true, data: { sdl: SDL }, fetchedAt: 'from s.graphql', schemaFile: 'schemas/s.graphql' });
    await sleep(700);
    const saves = h.posted.filter((m: any) => m.request && m.request.body && m.request.body.schemaFile === 'schemas/s.graphql');
    expect(saves.length).toBeGreaterThan(0);
    await h.close();
  });
});

describe('GraphQL mode: auto schema fetch and body types', () => {
  it('URL blur/paste asks the host once per URL; a skipped reason is shown; only GraphQL body shown', async () => {
    const { h } = await open('{ user { id } }');
    const url = h.document.getElementById('url') as any;
    url.value = 'https://api.example.com/graphql';
    url.dispatchEvent(new h.window.Event('input'));
    url.dispatchEvent(new h.window.Event('blur'));
    expect(h.posted.filter((m: any) => m.type === 'graphqlSchemaAuto').length).toBe(1);
    await h.post({ type: 'graphqlSchemaAutoSkipped', reason: 'Schema not fetched automatically: this host is not trusted yet. Press Fetch schema to confirm it.' });
    expect(h.text()).toContain('this host is not trusted yet');
    (h.document.getElementById('url') as any).dispatchEvent(new h.window.Event('blur'));
    expect(h.posted.filter((m: any) => m.type === 'graphqlSchemaAuto').length).toBe(1);
    const bodyTypes = [...h.document.querySelectorAll('[aria-label="Body type"] button')].map((b: any) => b.textContent);
    expect(bodyTypes).toEqual([]);
    expect(h.text()).toContain('switch the protocol to HTTP');
    await h.close();
  });
});
