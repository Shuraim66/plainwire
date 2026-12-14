import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
const execFileAsync = promisify(execFile);
import type { AddressInfo } from 'node:net';
import { ApiRequest, newRequest } from '../src/model/schema';
import { SnippetLang, toSnippet, OAUTH2_PLACEHOLDER } from '../src/snippets';

const GOLDEN = path.join(__dirname, 'fixtures', 'snippets');
const EXT: Record<SnippetLang, string> = { curl: 'sh', fetch: 'mjs', python: 'py', go: 'go' };
const LANGS: SnippetLang[] = ['curl', 'fetch', 'python', 'go'];

function cases(): Record<string, ApiRequest> {
  const json = newRequest('Create user', 'POST', '{{baseUrl}}/users');
  json.params = [{ name: 'notify', value: 'true' }, { name: 'off', value: 'x', enabled: false }];
  json.headers = [{ name: 'X-Request-Id', value: '{{reqId}}' }];
  json.body = { type: 'json', content: '{\n  "name": "{{name}}",\n  "note": "quote \\" and \\\\ and é and `tick`"\n}' };
  json.auth = { type: 'bearer', token: '{{API_TOKEN}}' };

  const mp = newRequest('Upload avatar', 'POST', 'https://api.example.test/avatars');
  mp.body = { type: 'form-data', form: [
    { name: 'title', value: 'Profile {{who}}' },
    { name: 'avatar', value: 'fixtures/avatar.png', type: 'file' },
    { name: 'doc', value: 'docs/a "b".pdf', type: 'file', contentType: 'application/pdf', fileName: 'report.pdf' },
    { name: 'skip', value: 'x', enabled: false },
  ] };
  mp.auth = { type: 'basic', username: '{{user}}', password: '{{PASSWORD}}' };
  mp.settings = { followRedirects: false, timeoutMs: 2500 };

  const bin = newRequest('Put blob', 'PUT', 'https://self-signed.test/blob');
  bin.body = { type: 'binary', file: 'data/blob.bin' };
  bin.auth = { type: 'oauth2', grant: 'client_credentials', tokenUrl: 'https://auth.test/token', clientId: '{{CLIENT_ID}}', clientSecret: '{{CLIENT_SECRET}}', clientAuth: 'basic' };
  bin.settings = { verifySsl: false, maxRedirects: 3 };

  const form = newRequest('Login form', 'POST', 'http://localhost:8080/login');
  form.body = { type: 'form-urlencoded', form: [{ name: 'user', value: 'ada' }, { name: 'pass', value: '{{PASSWORD}}' }, { name: 'q', value: 'a b&c' }] };

  const get = newRequest('List', 'GET', 'https://api.example.test/items?limit=5');
  get.headers = [{ name: 'Accept', value: 'application/json' }];
  return { 'json-bearer': json, 'multipart-basic': mp, 'binary-oauth2-insecure': bin, 'urlencoded': form, 'get': get };
}

describe('snippets: golden files', () => {
  for (const [name, req] of Object.entries(cases())) {
    for (const lang of LANGS) {
      it(`${name}.${EXT[lang]}`, () => {
        const file = path.join(GOLDEN, `${name}.${EXT[lang]}`);
        const out = toSnippet(req, lang);
        if (process.env.UPDATE_GOLDEN) fs.writeFileSync(file, out);
        expect(out).toBe(fs.readFileSync(file, 'utf8'));
      });
    }
  }
});

describe('snippets: secrets', () => {
  it('variables are never resolved; OAuth2 is a marked placeholder; files are referenced, not read', () => {
    for (const req of Object.values(cases())) {
      for (const lang of LANGS) {
        const out = toSnippet(req, lang);
        expect(out).not.toMatch(/FILE-CONTENT|PRIVATE KEY/);
        if (req.auth.type === 'bearer') expect(out).toContain('{{API_TOKEN}}');
        if (req.auth.type === 'oauth2') {
          expect(out).not.toContain('CLIENT_SECRET');
          if (lang !== 'curl') expect(out).toContain(OAUTH2_PLACEHOLDER);
        }
      }
    }
  });
  it('TLS-off requests carry a visible warning in every language', () => {
    const req = cases()['binary-oauth2-insecure'];
    expect(toSnippet(req, 'curl')).toContain('--insecure');
    for (const lang of ['fetch', 'python', 'go'] as const) expect(toSnippet(req, lang)).toMatch(/WARNING: TLS certificate verification is OFF/);
  });
});

// ---- the generated code is valid and actually sends the same request ----
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-snip-'));
let server: http.Server;
let base = '';
const seen: { method: string; url: string; headers: http.IncomingHttpHeaders; body: Buffer }[] = [];

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      seen.push({ method: req.method ?? '', url: req.url ?? '', headers: req.headers, body: Buffer.concat(chunks) });
      res.end('ok');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  fs.mkdirSync(path.join(tmp, 'fixtures'));
  fs.writeFileSync(path.join(tmp, 'fixtures', 'avatar.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 255]));
});
afterAll(() => server.close());

function runnable(): ApiRequest[] {
  const j = newRequest('j', 'POST', base + '/json');
  j.params = [{ name: 'q', value: 'a b' }];
  j.headers = [{ name: 'X-Test', value: 'yes' }];
  j.body = { type: 'json', content: '{"name":"Adé","n":1}' };
  j.auth = { type: 'basic', username: 'ada', password: 'pw:1' };
  const m = newRequest('m', 'POST', base + '/multi');
  m.body = { type: 'form-data', form: [{ name: 'title', value: 'Hi' }, { name: 'avatar', value: 'fixtures/avatar.png', type: 'file', contentType: 'image/png' }] };
  const u = newRequest('u', 'POST', base + '/form');
  u.body = { type: 'form-urlencoded', form: [{ name: 'a', value: 'x y' }, { name: 'b', value: '&=' }] };
  const b = newRequest('b', 'PUT', base + '/bin');
  b.body = { type: 'binary', file: 'fixtures/avatar.png' };
  return [j, m, u, b];
}

async function run(lang: SnippetLang, code: string, i: number): Promise<void> {
  const f = path.join(tmp, `s${i}.${EXT[lang]}`);
  fs.writeFileSync(f, code);
  // Async: the test server runs in this process and must keep answering.
  const opts = { cwd: tmp, timeout: 90000, env: { ...process.env, NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } };
  if (lang === 'fetch') await execFileAsync('node', [f], opts);
  else if (lang === 'python') await execFileAsync('python3', ['-I', f], opts);
  else if (lang === 'go') await execFileAsync('go', ['run', f], { ...opts, env: { ...opts.env, GO111MODULE: 'off' } });
  else await execFileAsync('sh', [f], opts);
}

async function parts(s: (typeof seen)[number]) {
  const fd = await new Response(new Uint8Array(s.body), { headers: { 'content-type': String(s.headers['content-type']) } }).formData();
  const out: Record<string, unknown> = {};
  for (const [k, v] of (fd as unknown as Iterable<[string, string | File]>)) out[k] = typeof v === 'string' ? v : { name: v.name, type: v.type, bytes: [...new Uint8Array(await v.arrayBuffer())] };
  return out;
}

describe('snippets: generated code runs and sends the same request', () => {
  for (const lang of LANGS) {
    it(lang, async () => {
      seen.length = 0;
      const reqs = runnable();
      for (let i = 0; i < reqs.length; i++) await run(lang, toSnippet(reqs[i], lang), i);
      expect(seen.map((s) => `${s.method} ${s.url}`)).toEqual(['POST /json?q=a%20b', 'POST /multi', 'POST /form', 'PUT /bin']);
      const [j, m, u, b] = seen;
      expect(j.headers['x-test']).toBe('yes');
      expect(j.headers.authorization).toBe('Basic ' + Buffer.from('ada:pw:1').toString('base64'));
      expect(j.headers['content-type']).toBe('application/json');
      expect(j.body.toString('utf8')).toBe('{"name":"Adé","n":1}');
      expect(await parts(m)).toEqual({ title: 'Hi', avatar: { name: 'avatar.png', type: 'image/png', bytes: [0x89, 0x50, 0x4e, 0x47, 0, 255] } });
      expect(String(u.headers['content-type'])).toMatch(/^application\/x-www-form-urlencoded/);
      expect(new URLSearchParams(u.body.toString()).getAll('b')).toEqual(['&=']);
      expect(new URLSearchParams(u.body.toString()).get('a')).toBe('x y');
      expect([...b.body]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 255]);
    }, 300000);
  }
});

describe('snippets: golden files are syntactically valid', () => {
  it('node --check, python py_compile, gofmt', () => {
    for (const f of fs.readdirSync(GOLDEN)) {
      const p = path.join(GOLDEN, f);
      if (f.endsWith('.mjs')) execFileSync('node', ['--check', p]);
      if (f.endsWith('.py')) execFileSync('python3', ['-I', '-c', 'import ast,sys; ast.parse(open(sys.argv[1]).read())', p]);
      if (f.endsWith('.go')) expect(execFileSync('gofmt', ['-l', '-e', p]).toString()).toBe('');
      if (f.endsWith('.sh')) execFileSync('sh', ['-n', p]);
    }
  });
});
