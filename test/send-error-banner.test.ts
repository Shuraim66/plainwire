import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

const js = fs.readFileSync(path.join(__dirname, '..', 'media', 'editor.js'), 'utf8');
const slice = (start: string, end: string) => { const i = js.indexOf(start); const j = js.indexOf(end, i); expect(i).toBeGreaterThan(-1); return js.slice(i, j); };
// showError, SEND_ERR_RE, clearSendError, clearSendErrorIfValid as shipped.
const banner = slice('  function showError(msg) {', '  /** Secondary request actions');
const problemFor = slice('  function problemFor(mode, text) {', '  function statusLine(');

function harness(withCM: boolean) {
  const el = { textContent: '', hidden: true };
  const document = { getElementById: (id: string) => (id === 'err' ? el : null) };
  const CM = withCM ? {
    validateJson: (t: string) => { try { JSON.parse(t); return undefined; } catch (e) { return { line: 1, column: 1, message: String(e) }; } },
    validateXml: (t: string) => (/^<(\w+)>.*<\/\1>$/s.test(t.trim()) ? undefined : { line: 1, column: 1, message: 'bad' }),
  } : null;
  const api = new Function('document', 'CM', `${problemFor}\n${banner}\nreturn { showError, clearSendError, clearSendErrorIfValid };`)(document, CM);
  return { el, ...api } as { el: typeof el; showError(m: string): void; clearSendError(re?: RegExp): void; clearSendErrorIfValid(mode: string, t: string): void };
}

const GRPC_BAD = 'Not sent: the message is not valid JSON (Unexpected token } in JSON at position 9).';

describe('stale send-error banner', () => {
  for (const withCM of [true, false]) {
    describe(withCM ? 'with CodeMirror' : 'plain textarea', () => {
      it('gRPC invalid-JSON refusal stays while still invalid, clears once the message is valid JSON', () => {
        const b = harness(withCM);
        b.showError(GRPC_BAD);
        b.clearSendErrorIfValid('json', '{"a": 1,}');
        expect(b.el.hidden).toBe(false);
        b.clearSendErrorIfValid('json', '{"a": 1}');
        expect(b.el.hidden).toBe(true);
        expect(b.el.textContent).toBe('');
      });
      it('"must be a JSON object" stays for valid non-object JSON', () => {
        const b = harness(withCM);
        b.showError('Not sent: the message must be a JSON object.');
        b.clearSendErrorIfValid('json', '[1]');
        expect(b.el.hidden).toBe(false);
        b.clearSendErrorIfValid('json', '{}');
        expect(b.el.hidden).toBe(true);
      });
      it('a {{var}} message drops the syntax refusal but not an unresolved-variable one', () => {
        const b = harness(withCM);
        b.showError(GRPC_BAD);
        b.clearSendErrorIfValid('json', '{"id": {{id}}}');
        expect(b.el.hidden).toBe(true);
        b.showError('Not sent: unresolved {{id}} in the message.');
        b.clearSendErrorIfValid('json', '{"id": {{id}}}');
        expect(b.el.hidden).toBe(false);
      });
    });
  }
  it('WebSocket client-side refusal clears on valid edit; text mode only clears "Message is empty."', () => {
    const b = harness(true);
    b.showError('Message not sent: invalid JSON at line 1, column 5: x. Switch to Text to send it as-is.');
    b.clearSendErrorIfValid('json', '{"ok":true}');
    expect(b.el.hidden).toBe(true);
    b.showError('Message is empty.');
    b.clearSendErrorIfValid('text', 'hello');
    expect(b.el.hidden).toBe(true);
    b.showError('Message not sent: unresolved {{x}}.');
    b.clearSendErrorIfValid('text', 'hello');
    expect(b.el.hidden).toBe(false);
  });
  it('HTTP body format refusal clears once the body is valid (JSON and XML)', () => {
    const b = harness(true);
    b.showError('Body is not valid JSON, so it cannot be formatted (variables like {{x}} must be inside quotes to format).');
    b.clearSendErrorIfValid('json', '{"a":1}');
    expect(b.el.hidden).toBe(true);
    b.showError('Body is not well-formed XML, so it cannot be formatted.');
    b.clearSendErrorIfValid('xml', '<a>');
    expect(b.el.hidden).toBe(false);
    b.clearSendErrorIfValid('xml', '<a>1</a>');
    expect(b.el.hidden).toBe(true);
  });
  it('clearSendError (retry / successful send) leaves unrelated banners alone', () => {
    const b = harness(true);
    b.showError('Send cancelled: host not confirmed.');
    b.clearSendError();
    expect(b.el.hidden).toBe(false);
    b.showError('Not connected. Press Connect first.');
    b.clearSendError();
    expect(b.el.hidden).toBe(false);
    b.showError(GRPC_BAD);
    b.clearSendError();
    expect(b.el.hidden).toBe(true);
  });
  it('wiring: cleared on retry, on a "sent" stream event, and on gRPC/WS/HTTP/GraphQL-variables edits', () => {
    expect(js).toMatch(/function send\(\) \{\n {4}clearTimeout\(saveTimer\);\n {4}clearSendError\(\);/);
    expect(js).toMatch(/appendTimeline\(m\.event\);[\s\S]{0,120}if \(m\.event\.kind === 'sent'\) clearSendError\(\);/);
    expect(js).toMatch(/'gRPC request message \(JSON\)', \(v\) => \{ req\.body\.content = v; st\.paint\(\); clearSendErrorIfValid\('json', v\); \}/);
    expect(js).toMatch(/req\.body\.content = v; st\.paint\(\); clearSendErrorIfValid\(mode, v\);/);
    expect(js).toMatch(/b\.content = v; st\.paint\(\); clearSendErrorIfValid\(b\.type, v\);/);
    expect(js).toMatch(/b\.variables = v; st\.paint\(\); clearSendErrorIfValid\('json', v\);/);
  });
  it('host: the gRPC client-stream write refusal is a banner message the webview recognises', () => {
    const host = fs.readFileSync(path.join(__dirname, '..', 'src', 'ui', 'editorPanel.ts'), 'utf8');
    expect(host).toMatch(/case 'grpcWrite':[\s\S]{0,900}fail\(`Not sent: the message is not valid JSON/);
  });
});

describe('gRPC stream button group spacing', () => {
  it('Send / End stream / Cancel group has a gap', () => {
    const css = fs.readFileSync(path.join(__dirname, '..', 'media', 'editor.css'), 'utf8');
    expect(css).toMatch(/\.grpc-stream-btns\s*\{[^}]*display:\s*inline-flex[^}]*gap:\s*\d+px/);
  });
});
