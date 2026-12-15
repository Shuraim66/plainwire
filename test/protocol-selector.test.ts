import { describe, expect, it } from 'vitest';
import { newRequest, normalizeRequest, parseNewRequestName, serializeRequest } from '../src/model/schema';
import { httpRequest, loadWebview } from './helpers/webview';

type Sel = { value: string; dispatchEvent(e: unknown): boolean; options: ArrayLike<{ value: string; textContent: string | null }> };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('New Request name shortcut', () => {
  it.each([
    ['POST Create user', { name: 'Create user', method: 'POST' }],
    ['ws Chat', { name: 'Chat', proto: 'websocket' }],
    ['SSE Feed', { name: 'Feed', proto: 'sse' }],
    ['Socket.IO Room', { name: 'Room', proto: 'socketio' }],
    ['GRPC Ping', { name: 'Ping', proto: 'grpc' }],
    ['GraphQL Users', { name: 'Users', proto: 'graphql' }],
    ['Get users', { name: 'users', method: 'GET' }],
    ['List users', { name: 'List users' }],
  ])('%j', (input, want) => {
    expect(parseNewRequestName(input)).toEqual(want);
  });
  it('a new gRPC request round-trips through the file format', () => {
    const r = { ...newRequest('p', 'GET', ''), protocol: 'grpc' as const, grpc: { service: '', method: '' }, body: { type: 'json' as const, content: '{}' } };
    expect(normalizeRequest(JSON.parse(serializeRequest(r))).protocol).toBe('grpc');
  });
});

describe('webview: protocol selector', () => {
  const lastSave = (h: { posted: Record<string, unknown>[] }) => (h.posted.filter((m) => m.type === 'save').pop() as { request: Record<string, unknown> }).request;
  it('top-left selector lists all six protocols, separate from the method dropdown', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    const proto = h.document.querySelector('.urlbar select.proto') as unknown as Sel;
    expect([...Array.from(proto.options)].map((o) => o.textContent)).toEqual(['HTTP', 'GraphQL', 'WebSocket', 'SSE', 'Socket.IO', 'gRPC']);
    expect(proto.value).toBe('http');
    const method = h.document.querySelector('.urlbar select.method') as unknown as Sel;
    expect([...Array.from(method.options)].map((o) => o.value)).toEqual(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
    // the selector is the first control in the URL bar
    expect((h.document.querySelector('.urlbar')!.firstElementChild as unknown as { className: string }).className).toContain('proto');
    await h.close();
  });
  it('HTTP -> GraphQL -> WebSocket -> HTTP', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    const pick = async (v: string) => {
      const sel = h.document.querySelector('.urlbar select.proto') as unknown as Sel;
      sel.value = v;
      sel.dispatchEvent(new h.window.Event('change'));
      await sleep(0);
    };
    await pick('graphql');
    expect(lastSave(h)).toMatchObject({ method: 'POST', body: { type: 'graphql' } });
    (lastSave(h).body as Record<string, unknown>).content = '{ me { id } }';
    await pick('websocket');
    expect(lastSave(h)).toMatchObject({ protocol: 'websocket' });
    expect(h.document.querySelector('.urlbar select.method')).toBeNull();
    await pick('http');
    expect(lastSave(h).protocol).toBeUndefined();
    expect(lastSave(h).method).toBe('GET');
    await h.close();
  });
  it('GraphQL -> HTTP keeps the query as a JSON body', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ method: 'POST', body: { type: 'graphql', content: '{ me }', variables: '{"a":1}' } }), file: 'a.json' });
    const sel = h.document.querySelector('.urlbar select.proto') as unknown as Sel;
    expect(sel.value).toBe('graphql');
    sel.value = 'http';
    sel.dispatchEvent(new h.window.Event('change'));
    await sleep(0);
    const b = lastSave(h).body as { type: string; content: string };
    expect(b.type).toBe('json');
    expect(JSON.parse(b.content)).toEqual({ query: '{ me }', variables: { a: 1 } });
    await h.close();
  });
});
