// Socket.IO and gRPC auto-generated header lists in the Headers tab (Window 2 item 5c).
import { describe, expect, it } from 'vitest';
import { httpRequest, loadWebview } from './helpers/webview';

/* eslint-disable @typescript-eslint/no-explicit-any */
async function headersTab(over: Record<string, unknown>) {
  const h = await loadWebview();
  await h.post({ type: 'load', request: httpRequest(over), file: 'x.json' });
  const tab = Array.from(h.document.querySelectorAll('button') as ArrayLike<any>).find((b) => /^Headers|^Metadata/.test(b.textContent));
  tab.click();
  return h;
}
describe('auto-generated header lists for gRPC and Socket.IO', () => {
  it('gRPC lists content-type, te, user-agent and grpc-timeout', async () => {
    const h = await headersTab({ protocol: 'grpc', url: 'grpc://127.0.0.1:50051', grpc: { service: '', method: '' }, body: { type: 'json', content: '{}' } });
    const t = h.text();
    for (const s of ['application/grpc', 'trailers', 'grpc-node-js', 'grpc-timeout']) expect(t).toContain(s);
    expect(t).not.toContain('not listed here yet');
    await h.close();
  });
  it('Socket.IO lists the engine.io handshake parts', async () => {
    const h = await headersTab({ protocol: 'socketio', url: 'http://127.0.0.1:3000', body: { type: 'text', content: '' } });
    expect(h.text()).toContain('query: EIO');
    expect(h.text()).toContain('Sec-WebSocket-Key');
    await h.close();
  });
});
