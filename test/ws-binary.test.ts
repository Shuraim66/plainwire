import { describe, expect, it } from 'vitest';
import { decodeUtf8Text, hexdump, MAX_HEX, shownFrame } from '../src/stream/websocket';
import { httpRequest, loadWebview } from './helpers/webview';

const id = (s: string) => s;

describe('binary WebSocket frames', () => {
  it('hexdump has offsets, hex bytes and an ASCII column', () => {
    const d = hexdump(Buffer.concat([Buffer.from('Hello, binary'), Buffer.from([0, 1, 0xff]), Buffer.from(' world!')]));
    expect(d.split('\n')[0]).toBe('00000000  48 65 6c 6c 6f 2c 20 62  69 6e 61 72 79 00 01 ff  |Hello, binary...|');
    expect(d.split('\n')[1]).toMatch(/^00000010 {2}20 77 6f 72 6c 64 21 {2}\s+\| world!\|$/);
  });
  it('caps the hexdump and says how much is left', () => {
    const d = hexdump(Buffer.alloc(MAX_HEX + 10));
    expect(d.split('\n').pop()).toBe('... 10 more bytes not shown');
  });
  it('binary frame with UTF-8 JSON is decoded, with a hexdump alongside, not truncated', () => {
    const json = JSON.stringify({ type: 'tick', data: Array.from({ length: 500 }, (_, i) => ({ i, name: `item ${i}`, ok: true })) });
    const s = shownFrame(Buffer.from(json, 'utf8'), true, id);
    expect(s.utf8).toBe(true);
    expect(s.text).toBe(json);
    expect(s.truncated).toBe(false);
    expect(s.hex).toMatch(/^00000000 {2}7b 22 74 79/);
  });
  it('multi-byte UTF-8 text is decoded', () => {
    expect(decodeUtf8Text(Buffer.from('héllo wörld ✓', 'utf8'))).toBe('héllo wörld ✓');
  });
  it('true binary keeps a hexdump and a size summary', () => {
    const s = shownFrame(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]), true, id);
    expect(s.utf8).toBeUndefined();
    expect(s.text).toBe('[binary 9 bytes]');
    expect(s.hex).toContain('|.PNG.....|');
  });
  it('a masked secret is masked in the text and the hexdump is dropped', () => {
    const redact = (t: string) => t.split('s3cr3t').join('***');
    const s = shownFrame(Buffer.from('{"token":"s3cr3t"}'), true, redact);
    expect(s.text).toBe('{"token":"***"}');
    expect(s.hex).toBeUndefined();
    const b = shownFrame(Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from('s3cr3t')]), true, redact);
    expect(b.hex).toBeUndefined();
    expect(b.text).toMatch(/hexdump hidden/);
  });
  it('text frames are unchanged', () => {
    expect(shownFrame(Buffer.from('hi'), false, id)).toEqual({ text: 'hi', truncated: false });
  });
});

describe('webview: binary frame Message / Hexdump toggle', () => {
  it('UTF-8 JSON frame shows pretty JSON, toggles to the hexdump', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ protocol: 'websocket', url: 'ws://h/x' }), file: 'a.json' });
    const s = shownFrame(Buffer.from('{"a":1}'), true, id);
    await h.post({ type: 'stream', event: { at: 1, kind: 'received', dir: 'in', size: 7, binary: true, ...s } });
    const tl = () => h.document.getElementById('tl')!.textContent ?? '';
    expect(tl()).toContain('binary (UTF-8)');
    expect(tl()).toContain('"a": 1');
    const hexBtn = [...h.document.querySelectorAll('#tl .seg button')].find((b) => b.textContent === 'Hexdump') as unknown as { click(): void };
    hexBtn.click();
    expect(tl()).toContain('|{"a":1}|');
    await h.close();
  });
  it('true binary frame shows the hexdump without a toggle', async () => {
    const h = await loadWebview();
    await h.post({ type: 'load', request: httpRequest({ protocol: 'websocket', url: 'ws://h/x' }), file: 'a.json' });
    const s = shownFrame(Buffer.from([0, 1, 2, 0x41]), true, id);
    await h.post({ type: 'stream', event: { at: 1, kind: 'received', dir: 'in', size: 4, binary: true, ...s } });
    expect(h.document.getElementById('tl')!.textContent).toContain('|...A|');
    expect(h.document.querySelector('#tl .seg')).toBeNull();
    await h.close();
  });
});

describe('handshake request header masking', () => {
  it('masks credentials by name, keeps the scheme word and cookie names, shows the WebSocket key', async () => {
    const { maskRequestHeader } = await import('../src/stream/websocket');
    expect(maskRequestHeader('Authorization', 'Bearer abc', id)).toBe('Bearer ••••••');
    expect(maskRequestHeader('X-API-Key', 'abc', id)).toBe('••••••');
    expect(maskRequestHeader('Cookie', 'a=1; b=2', id)).toBe('a=••••••; b=••••••');
    expect(maskRequestHeader('Sec-WebSocket-Key', 'dGhlIHNhbXBsZSBub25jZQ==', id)).toBe('dGhlIHNhbXBsZSBub25jZQ==');
    expect(maskRequestHeader('X-Trace', 'has s3cr3t', (t) => t.replace('s3cr3t', '***'))).toBe('has ***');
  });
});
