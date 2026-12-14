import * as net from 'node:net';
import { describe, expect, it } from 'vitest';
import { friendlyNetworkError, sendRequest } from '../src/http/send';

const wrap = (code: string, message: string, extra: Record<string, string> = {}) =>
  Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error(message), { code, ...extra }) });

describe('plain-language network errors', () => {
  it('maps DNS, refused, timeout, TLS to a human headline with detail second', () => {
    const dns = friendlyNetworkError(wrap('ENOTFOUND', 'getaddrinfo ENOTFOUND api.nope.test', { hostname: 'api.nope.test' }));
    expect(dns).toMatch(/^Could not find host api\.nope\.test \(DNS lookup failed\)/);
    expect(dns).toMatch(/Detail: getaddrinfo ENOTFOUND/);
    expect(friendlyNetworkError(wrap('ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:9'))).toMatch(/^Connection refused\..*Detail: connect ECONNREFUSED/);
    expect(friendlyNetworkError(wrap('UND_ERR_CONNECT_TIMEOUT', 'Connect Timeout Error'))).toMatch(/^Connection timed out/);
    expect(friendlyNetworkError(wrap('DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed certificate'))).toMatch(/^TLS\/certificate check failed.*Verification stays on/);
    expect(friendlyNetworkError(new Error('something odd'))).toBe('something odd');
  });

  it('real refused connection on localhost gets the plain headline', async () => {
    const port = await new Promise<number>((res) => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = (s.address() as net.AddressInfo).port; s.close(() => res(p)); }); });
    const r = await sendRequest({ method: 'GET', url: `http://127.0.0.1:${port}/`, headers: [], body: undefined } as never, { timeoutMs: 3000 });
    expect(r.status).toBe(0);
    expect(r.error).toMatch(/^Connection refused/);
    expect(r.error).not.toMatch(/^fetch failed/);
  });
});
