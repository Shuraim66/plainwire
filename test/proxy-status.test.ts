import { describe, expect, it } from 'vitest';
import { proxyStatusLine } from '../src/http/proxy';
import { httpRequest, loadWebview } from './helpers/webview';

describe('proxy status line (request Settings tab)', () => {
  it('direct, through a proxy (no credentials shown), bypassed, invalid', () => {
    expect(proxyStatusLine('https://api.example.com/x', undefined, {})).toBe('No proxy configured: requests connect directly.');
    const line = proxyStatusLine('https://api.example.com/x', { url: 'http://u:secret@proxy.local:8080', bypass: [], username: 'u', password: 'secret' }, {});
    expect(line).toMatch(/^This request goes through the HTTP proxy proxy\.local:8080 \(from .+\), with credentials\.$/);
    expect(line).not.toContain('secret');
    expect(proxyStatusLine('http://127.0.0.1:3000/', { url: 'http://proxy.local:8080', bypass: [] }, {})).toMatch(/connects directly \(loopback or bypass list\)/);
    expect(proxyStatusLine('https://a.internal/', { url: 'socks5h://p:1080', bypass: ['.internal'] }, {})).toMatch(/connects directly/);
    expect(proxyStatusLine('https://a/', { url: 'ftp://nope', bypass: [] }, {})).toMatch(/^The proxy setting is invalid/);
  });
  it('Settings tab shows the Proxy box with the host line and both buttons', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest(), file: 'a.json' });
    const tab = [...h.document.querySelectorAll('.subtabs .st')].find((b) => b.getAttribute('data-tab') === 'settings') as unknown as { click(): void };
    tab.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(h.posted.some((m) => m.type === 'proxyInfo')).toBe(true);
    await h.post({ type: 'proxyInfo', line: 'No proxy configured: requests connect directly.' });
    expect(h.document.getElementById('proxy-line')!.textContent).toBe('No proxy configured: requests connect directly.');
    (h.document.getElementById('proxy-open') as unknown as { click(): void }).click();
    (h.document.getElementById('proxy-creds') as unknown as { click(): void }).click();
    expect(h.posted).toContainEqual({ type: 'openProxySettings' });
    expect(h.posted).toContainEqual({ type: 'setProxyCredentials' });
    await h.close();
  });
});
