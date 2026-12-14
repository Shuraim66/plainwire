import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { sendRequest } from '../src/http/send';
import { buildRequest } from '../src/http/build';
import { guessContentType, locateUpload, makeFileReader, storablePath, uploadPaths } from '../src/http/files';
import { newRequest, parseRequest, serializeRequest, FormatError } from '../src/model/schema';
import { executeRequest } from '../src/auth/execute';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { runCollection } from '../src/runner/runner';

const SECRET = 'FILE-CONTENT-7f3a9c-never-logged';
let root = '';
let outsideDir = '';
let base = '';
let server: http.Server;
let last: { contentType: string; raw: Buffer } = { contentType: '', raw: Buffer.alloc(0) };

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-up-root-'));
  outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-up-out-'));
  fs.mkdirSync(path.join(root, 'fixtures'));
  fs.writeFileSync(path.join(root, 'fixtures', 'avatar.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]));
  fs.writeFileSync(path.join(root, 'fixtures', 'notes.txt'), SECRET);
  fs.writeFileSync(path.join(outsideDir, 'id_rsa'), 'PRIVATE KEY');
  fs.symlinkSync(path.join(outsideDir, 'id_rsa'), path.join(root, 'fixtures', 'link-out'));
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      last = { contentType: req.headers['content-type'] ?? '', raw: Buffer.concat(chunks) };
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ bytes: last.raw.length }));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());

/** Parse what the server received with the platform multipart parser. */
async function received(): Promise<FormData> {
  return new Response(new Uint8Array(last.raw), { headers: { 'content-type': last.contentType } }).formData();
}
const ctx = () => ({ cache: new TokenCache(), redactor: new Redactor() });

function multipartReq() {
  const req = newRequest('upload', 'POST', base + '/up');
  req.body = {
    type: 'form-data',
    form: [
      { name: 'title', value: 'Hello {{who}}' },
      { name: 'avatar', value: 'fixtures/avatar.png', type: 'file' },
      { name: 'notes', value: '{{dir}}/notes.txt', type: 'file', contentType: 'text/x-notes', fileName: 'renamed.txt' },
      { name: 'skipped', value: 'fixtures/avatar.png', type: 'file', enabled: false },
    ],
  };
  return req;
}

describe('multipart file upload: real round trip', () => {
  it('sends text and file parts with filename and content type (guessed or explicit)', async () => {
    const x = await executeRequest(multipartReq(), [{ who: 'Ada', dir: 'fixtures' }], sendRequest, { ...ctx(), readFile: makeFileReader(root) });
    expect(x.response.status).toBe(200);
    expect(last.contentType).toMatch(/^multipart\/form-data; boundary=/);
    const fd = await received();
    expect(fd.get('title')).toBe('Hello Ada');
    const avatar = fd.get('avatar') as File;
    expect(avatar.name).toBe('avatar.png');
    expect(avatar.type).toBe('image/png');
    expect([...new Uint8Array(await avatar.arrayBuffer())]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
    const notes = fd.get('notes') as File;
    expect(notes.name).toBe('renamed.txt');
    expect(notes.type).toBe('text/x-notes');
    expect(await notes.text()).toBe(SECRET);
    expect(fd.has('skipped')).toBe(false);
  });

  it('binary body sends the file bytes as-is with application/octet-stream unless a header overrides', async () => {
    const req = newRequest('bin', 'PUT', base + '/bin');
    req.body = { type: 'binary', file: 'fixtures/avatar.png' };
    await executeRequest(req, [], sendRequest, { ...ctx(), readFile: makeFileReader(root) });
    expect(last.contentType).toBe('application/octet-stream');
    expect([...last.raw]).toEqual([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
    req.headers = [{ name: 'Content-Type', value: 'image/png' }];
    await executeRequest(req, [], sendRequest, { ...ctx(), readFile: makeFileReader(root) });
    expect(last.contentType).toBe('image/png');
  });

  it('file contents never appear in results, runner output or history-shaped data', async () => {
    const x = await executeRequest(multipartReq(), [{ who: 'Ada', dir: 'fixtures' }], sendRequest, { ...ctx(), readFile: makeFileReader(root) });
    expect(JSON.stringify(x)).not.toContain(SECRET);
    const s = await runCollection([{ file: 'a.json', label: 'a', request: multipartReq() }], [{ who: 'A', dir: 'fixtures' }], sendRequest, { readFile: makeFileReader(root) });
    expect(s.results[0].passed).toBe(true);
    expect(JSON.stringify(s)).not.toContain(SECRET);
    // The request file stores the path only.
    expect(serializeRequest(multipartReq())).not.toContain(SECRET);
  });
});

describe('upload path safety', () => {
  it('refuses files outside the workspace root (absolute, ../ and symlink escapes); nothing is sent', async () => {
    for (const p of [path.join(outsideDir, 'id_rsa'), `../${path.basename(outsideDir)}/id_rsa`, 'fixtures/link-out']) {
      const req = newRequest('bad', 'POST', base + '/bad');
      req.body = { type: 'form-data', form: [{ name: 'f', value: p, type: 'file' }] };
      last = { contentType: '', raw: Buffer.alloc(0) };
      const x = await executeRequest(req, [], sendRequest, { ...ctx(), readFile: makeFileReader(root) });
      expect(x.notSent).toBe(true);
      expect(x.response.error).toMatch(/outside the workspace folder; not read.*Nothing was sent/);
      expect(last.raw.length).toBe(0);
      expect(JSON.stringify(x)).not.toContain('PRIVATE KEY');
    }
  });
  it('allows an outside file only when the caller explicitly allows that exact path', async () => {
    const abs = path.join(outsideDir, 'id_rsa');
    const reader = makeFileReader(root, (a) => a === abs);
    expect(new TextDecoder().decode(reader(abs).data)).toBe('PRIVATE KEY');
    expect(() => makeFileReader(root, (a) => a === abs)('fixtures/link-out')).toThrow(/outside/);
  });
  it('missing file, directory, no reader: clear errors, nothing sent', async () => {
    const req = newRequest('m', 'POST', base + '/m');
    req.body = { type: 'binary', file: 'fixtures/nope.bin' };
    let x = await executeRequest(req, [], sendRequest, { ...ctx(), readFile: makeFileReader(root) });
    expect(x.response.error).toMatch(/not found/);
    req.body.file = 'fixtures';
    x = await executeRequest(req, [], sendRequest, { ...ctx(), readFile: makeFileReader(root) });
    expect(x.response.error).toMatch(/not a regular file/);
    x = await executeRequest(req, [], sendRequest, ctx());
    expect(x.notSent).toBe(true);
    expect(buildRequest(req, []).fileError).toMatch(/only be read when sending/);
  });
  it('GET/HEAD never read files', () => {
    const req = newRequest('g', 'GET', base);
    req.body = { type: 'binary', file: 'fixtures/avatar.png' };
    let called = 0;
    const b = buildRequest(req, [], () => { called++; return { data: new Uint8Array(), baseName: 'x' }; });
    expect(called).toBe(0);
    expect(b.fileError).toBeUndefined();
  });
  it('locateUpload / storablePath / uploadPaths', () => {
    expect(locateUpload(root, 'fixtures/avatar.png').inside).toBe(true);
    expect(locateUpload(root, '/etc/hostname').inside).toBe(false);
    expect(storablePath(root, path.join(root, 'fixtures', 'avatar.png'))).toBe('fixtures/avatar.png');
    expect(storablePath(root, '/tmp/x.bin')).toBe('/tmp/x.bin');
    expect(storablePath(undefined, '/tmp/x.bin')).toBe('/tmp/x.bin');
    expect(uploadPaths(multipartReq(), [{ dir: 'd' }])).toEqual(['fixtures/avatar.png', 'd/notes.txt']);
    expect(guessContentType('a.PDF')).toBe('application/pdf');
    expect(guessContentType('noext')).toBe('application/octet-stream');
  });
});

describe('schema: file fields and binary body', () => {
  it('round-trips file fields and binary body; file fields only in form-data', () => {
    const text = serializeRequest(multipartReq());
    expect(text).toContain('{\n        "name": "notes",\n        "value": "{{dir}}/notes.txt",\n        "type": "file",\n        "contentType": "text/x-notes",\n        "fileName": "renamed.txt"\n      }');
    expect(parseRequest(text).body).toEqual(multipartReq().body);
    const bin = newRequest('b', 'POST', 'x');
    bin.body = { type: 'binary', file: 'a/b.bin' };
    expect(parseRequest(serializeRequest(bin)).body).toEqual({ type: 'binary', file: 'a/b.bin' });
    expect(() => parseRequest('{"kind":"request","body":{"type":"form-urlencoded","form":[{"name":"a","value":"b","type":"file"}]}}')).toThrow(/only allowed in form-data/);
    expect(() => parseRequest('{"kind":"request","body":{"type":"form-data","form":[{"name":"a","value":"b","type":"blob"}]}}')).toThrow(FormatError);
  });
});
