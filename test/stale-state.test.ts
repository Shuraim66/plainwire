import { describe, expect, it } from 'vitest';
import { isVariableSource } from '../src/model/environments';
import { httpRequest, loadWebview } from './helpers/webview';

describe('variable sources trigger a refresh (stale unresolved warning)', () => {
  const root = '/ws';
  const api = '/ws/plainwire';
  it('matches .env, .env.<name> at the root and environments.json in the requests folder', () => {
    expect(isVariableSource(root, api, '/ws/.env')).toBe(true);
    expect(isVariableSource(root, api, '/ws/.env.dev')).toBe(true);
    expect(isVariableSource(root, api, '/ws/plainwire/environments.json')).toBe(true);
    expect(isVariableSource('C:\\ws', 'C:\\ws\\plainwire', 'C:\\ws\\.env')).toBe(true);
  });
  it('ignores other files', () => {
    expect(isVariableSource(root, api, '/ws/sub/.env')).toBe(false);
    expect(isVariableSource(root, api, '/ws/.envrc/x')).toBe(false);
    expect(isVariableSource(root, api, '/ws/plainwire/a.json')).toBe(false);
    expect(isVariableSource(root, api, '/ws/environments.json')).toBe(false);
  });
  it('webview clears the unresolved line when a new vars message says all resolve', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ url: '{{baseUrl}}/x' }), file: 'a.json' });
    await h.post({ type: 'vars', info: [{ name: 'baseUrl', resolved: false }], line: 'Unresolved: {{baseUrl}}' });
    const line = h.document.getElementById('varline') as unknown as { hidden: boolean };
    expect(line.hidden).toBe(false);
    await h.post({ type: 'vars', info: [{ name: 'baseUrl', resolved: true, preview: 'http://x' }], line: '' });
    expect(line.hidden).toBe(true);
    await h.close();
  });
});

describe('WebSocket "Not connected" banner (stale state)', () => {
  const ws = () => httpRequest({ protocol: 'websocket', url: 'ws://localhost:1/x', body: { type: 'text', content: 'hi' } });
  it('label follows the state even while the message editor has focus', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: ws(), file: 'a.json' });
    await h.post({ type: 'streamState', state: 'closed', connecting: false, info: {} });
    const label = () => h.document.getElementById('conn-label')!.textContent;
    expect(label()).toBe('Not connected');
    // Simulate focus inside the editor host (keep-focus render path).
    const host = h.document.querySelector('.cm-host') as unknown as { focus(): void } | null;
    const ta = h.document.querySelector('.req textarea') as unknown as { focus(): void } | null;
    if (host) { const t = h.document.createElement('textarea'); (host as unknown as { append(n: unknown): void }).append(t); t.focus(); } else ta?.focus();
    await h.post({ type: 'streamState', state: 'open', connecting: false, info: { kind: 'websocket' } });
    expect(label()).toBe('Connected');
    await h.close();
  });
  it('a stale "Not connected" error is cleared once the connection opens', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: ws(), file: 'a.json' });
    await h.post({ type: 'error', message: 'Not connected. Press Connect first.' });
    expect((h.document.getElementById('err') as unknown as { hidden: boolean }).hidden).toBe(false);
    await h.post({ type: 'streamState', state: 'open', connecting: false, info: {} });
    expect((h.document.getElementById('err') as unknown as { hidden: boolean }).hidden).toBe(true);
    await h.close();
  });
  it('a late "Not connected" arriving after open is ignored, and messages/ping clear any leftover banner', async () => {
    const h = await loadWebview();
    const err = () => h.document.getElementById('err') as unknown as { hidden: boolean; textContent: string };
    await h.post({ type: 'load', request: ws(), file: 'a.json' });
    await h.post({ type: 'streamState', state: 'open', connecting: false, info: { kind: 'websocket' } });
    await h.post({ type: 'error', message: 'Not connected.' });
    expect(err().hidden).toBe(true);
    // A banner left from before (e.g. set while the state message raced) goes away on the next message.
    (h.document.getElementById('err') as unknown as { textContent: string; hidden: boolean }).textContent = 'Not connected.';
    err().hidden = false;
    await h.post({ type: 'stream', event: { t: Date.now(), dir: 'in', kind: 'message', data: 'pong' } });
    expect(err().hidden).toBe(true);
    // Other errors still show while open.
    await h.post({ type: 'error', message: 'Message not sent: unresolved {{x}}.' });
    expect(err().hidden).toBe(false);
    await h.close();
  });
});
