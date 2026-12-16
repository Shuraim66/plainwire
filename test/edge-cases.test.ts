/**
 * Edge-case QA tests against the pure modules (schema, store, variables,
 * environments, http/build, importers, writer). No vscode import.
 */
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildRequest } from '../src/http/build';
import { importPath } from '../src/importers';
import { importPostmanCollection } from '../src/importers/postman';
import { convertThunderCollection, importThunderDir, importThunderJson } from '../src/importers/thunder';
import { writeImport } from '../src/importers/writer';
import { parseEnvironments, resolveVarMaps } from '../src/model/environments';
import { FormatError, newRequest, parseRequest, serializeRequest, slugify } from '../src/model/schema';
import { createFolder, createRequestFile, flattenRequests, readRequest, renameRequestFile, scanFolder } from '../src/model/store';
import { substitute } from '../src/model/variables';

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-edge-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

describe('unicode and emoji names', () => {
  const names = ['Créer un utilisateur', 'ユーザー一覧', '🚀 Launch', '👍', 'Ünïcödé ✓ mix 日本'];

  it('round-trips names through serialize/parse unchanged', () => {
    for (const n of names) {
      const r = newRequest(n, 'POST', 'https://例え.jp/パス?q=🔥');
      r.body = { type: 'json', content: '{"emoji":"😀","jp":"日本"}' };
      const back = parseRequest(serializeRequest(r));
      expect(back.name).toBe(n);
      expect(back.url).toBe(r.url);
      expect(back.body.content).toBe(r.body.content);
    }
  });

  it('slugify always yields a non-empty ASCII file-safe name', () => {
    for (const n of names) {
      const s = slugify(n);
      expect(s.length).toBeGreaterThan(0);
      expect(s).toMatch(/^[a-z0-9._-]+$/);
    }
    expect(slugify('Créer')).toBe('creer');
    expect(slugify('👍')).toBe('untitled');
  });

  it('creates distinct files for names that slug to the same thing and tree shows original names', () => {
    const dir = path.join(root, 'api');
    const files = ['👍', '🚀', 'ユーザー'].map((n) => createRequestFile(dir, n));
    expect(new Set(files).size).toBe(3);
    const tree = scanFolder(dir);
    expect(tree.requests.map((r) => r.name).sort()).toEqual(['ユーザー', '🚀', '👍'].sort());
    expect(tree.requests.every((r) => !r.error)).toBe(true);
  });
});

describe('very long names', () => {
  it('names > 255 bytes produce file names within filesystem limits', () => {
    const long = 'é'.repeat(200) + 'x'.repeat(300); // ~700 bytes UTF-8
    expect(Buffer.byteLength(long)).toBeGreaterThan(255);
    const dir = path.join(root, 'api');
    const f1 = createRequestFile(dir, long);
    const f2 = createRequestFile(dir, long);
    expect(Buffer.byteLength(path.basename(f1))).toBeLessThanOrEqual(255);
    expect(f1).not.toBe(f2);
    expect(readRequest(f1).name).toBe(long);
    const folder = createFolder(dir, '📁'.repeat(300));
    expect(fs.statSync(folder).isDirectory()).toBe(true);
    const renamed = renameRequestFile(f1, 'z'.repeat(1000));
    expect(Buffer.byteLength(path.basename(renamed))).toBeLessThanOrEqual(255);
    expect(readRequest(renamed).name).toBe('z'.repeat(1000));
  });
});

describe('duplicate names', () => {
  it('store never overwrites when names collide case-insensitively', () => {
    const dir = path.join(root, 'api');
    const a = createRequestFile(dir, 'Get Users');
    const b = createRequestFile(dir, 'get users');
    const c = createRequestFile(dir, 'GET USERS');
    expect(new Set([a, b, c]).size).toBe(3);
    expect(flattenRequests(scanFolder(dir))).toHaveLength(3);
  });

  it('import writer keeps every duplicate-named request and collection', () => {
    const reqs = [1, 2, 3].map((i) => ({ _id: `r${i}`, name: 'Same', method: 'GET', url: `http://x/${i}`, containerId: '' }));
    const res = importThunderJson({ client: 'Thunder Client', collectionName: 'Dup', folders: [], requests: reqs });
    res.collections.push(JSON.parse(JSON.stringify(res.collections[0])));
    const rep = writeImport(res, root, path.join(root, 'api'));
    expect(rep.requests).toBe(6);
    expect(rep.collections.map((c) => path.basename(c.dir))).toEqual(['dup', 'dup-2']);
    const urls = flattenRequests(scanFolder(path.join(root, 'api', 'dup'))).map((n) => readRequest(n.file).url).sort();
    expect(urls).toEqual(['http://x/1', 'http://x/2', 'http://x/3']);
  });
});

describe('empty collections', () => {
  it('empty api folder and missing folder scan to empty trees', () => {
    expect(scanFolder(path.join(root, 'nope')).requests).toEqual([]);
    fs.mkdirSync(path.join(root, 'api'));
    const t = scanFolder(path.join(root, 'api'));
    expect(t.folders).toEqual([]);
    expect(t.requests).toEqual([]);
  });

  it('empty Thunder export / Postman collection import without crashing', () => {
    const t = importThunderJson({ client: 'Thunder Client', collectionName: 'Empty', folders: [], requests: [] });
    expect(t.collections[0]).toMatchObject({ name: 'Empty', folders: [], requests: [] });
    const p = importPostmanCollection({ info: { name: 'E', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' }, item: [] });
    expect(p.collections[0].requests).toEqual([]);
    const rep = writeImport(t, root, path.join(root, 'api'));
    expect(rep.requests).toBe(0);
    expect(fs.existsSync(path.join(root, 'api', 'empty'))).toBe(true);
  });

  it('empty Thunder v4 collection dir (only _info.json)', () => {
    const d = path.join(root, 'tc', 'collections', 'c');
    fs.mkdirSync(d, { recursive: true });
    fs.writeFileSync(path.join(d, '_info.json'), JSON.stringify({ _id: 'c', colName: 'Only info' }));
    const res = importThunderDir(path.join(root, 'tc'));
    expect(res.collections).toHaveLength(1);
    expect(res.collections[0].requests).toEqual([]);
  });
});

describe('malformed request files', () => {
  const bad: [string, string][] = [
    ['truncated.json', '{"kind":"request","name":"x"'],
    ['badmethod.json', '{"kind":"request","method":"FETCH"}'],
    ['badbody.json', '{"kind":"request","body":{"type":"multipart-mixed"}}'],
    ['badauth.json', '{"kind":"request","auth":{"type":"kerberos"}}'],
    ['badheaders.json', '{"kind":"request","headers":"nope"}'],
    ['future.json', '{"kind":"request","version":99}'],
    ['bom.json', '﻿{"kind":"request","name":"bom"}'],
    ['empty.json', ''],
  ];

  it('scan shows them as error nodes instead of throwing; foreign JSON is ignored', () => {
    const dir = path.join(root, 'api');
    fs.mkdirSync(dir);
    for (const [n, t] of bad) fs.writeFileSync(path.join(dir, n), t);
    fs.writeFileSync(path.join(dir, 'package.json'), '{"name":"not ours"}');
    fs.writeFileSync(path.join(dir, 'array.json'), '[1,2,3]');
    fs.writeFileSync(path.join(dir, 'null.json'), 'null');
    fs.writeFileSync(path.join(dir, 'ok.json'), serializeRequest(newRequest('OK')));
    const t = scanFolder(dir);
    const byFile = Object.fromEntries(t.requests.map((r) => [path.basename(r.file), r]));
    expect(byFile['ok.json'].error).toBeUndefined();
    for (const [n] of bad) expect(byFile[n]?.error, n).toBeTruthy();
    expect(byFile['package.json']).toBeUndefined();
    expect(byFile['array.json']).toBeUndefined();
    expect(byFile['null.json']).toBeUndefined();
  });

  it('parseRequest throws FormatError (never a raw TypeError) on bad input', () => {
    for (const [, t] of bad) expect(() => parseRequest(t)).toThrow(FormatError);
    expect(() => parseRequest('{"kind":"request","params":[null]}')).toThrow(FormatError);
  });

  it('non-string scalar fields are coerced, not crashed on', () => {
    const r = parseRequest('{"kind":"request","name":42,"url":null,"seq":"3","docs":7}');
    expect(r.name).toBe('42');
    expect(r.url).toBe('');
    expect(r.seq).toBeUndefined();
    expect(r.docs).toBeUndefined();
  });
});

describe('environments with missing variables', () => {
  it('reports each missing var once and leaves the placeholder in place', () => {
    const env = parseEnvironments(JSON.stringify({ kind: 'environments', version: 1, environments: { dev: { baseUrl: 'http://dev' } } }));
    const maps = resolveVarMaps({ envFile: env, active: 'dev' });
    const req = newRequest('x', 'POST', '{{baseUrl}}/u/{{id}}?t={{token}}');
    req.headers = [{ name: 'Authorization', value: 'Bearer {{token}}' }];
    req.body = { type: 'json', content: '{"a":"{{ missing_one }}"}' };
    const b = buildRequest(req, maps);
    expect(b.url).toBe('http://dev/u/{{id}}?t={{token}}');
    expect(b.missingVars.sort()).toEqual(['id', 'missing_one', 'token']);
  });

  it('active env that does not exist resolves nothing and does not throw', () => {
    const env = parseEnvironments('{"kind":"environments","environments":{"dev":{"a":"1"}}}');
    expect(resolveVarMaps({ envFile: env, active: 'prod' })).toEqual([]);
    expect(substitute('{{a}}').missing).toEqual(['a']);
  });

  it('empty-string values count as defined, not missing', () => {
    expect(substitute('[{{a}}]', { a: '' })).toEqual({ text: '[]', missing: [] });
  });

  it('non-string env values are stringified; junk entries skipped', () => {
    const env = parseEnvironments('{"kind":"environments","environments":{"dev":{"n":5,"b":true,"o":{"x":1}},"bad":null,"s":"str"}}');
    expect(env.environments.dev).toEqual({ n: '5', b: 'true', o: '{"x":1}' });
    expect(Object.keys(env.environments)).toEqual(['dev']);
  });

  it('values are not re-expanded (no recursion / injection)', () => {
    expect(substitute('{{a}}', { a: '{{b}}', b: 'secret' }).text).toBe('{{b}}');
  });
});

describe('performance sanity: 500-request collection', () => {
  it('imports, writes, scans and builds 500 requests well under generous bounds', () => {
    const folders = Array.from({ length: 20 }, (_, i) => ({ _id: `f${i}`, name: `Folder ${i}`, containerId: i >= 10 ? `f${i - 10}` : '', sortNum: i }));
    const requests = Array.from({ length: 500 }, (_, i) => ({
      _id: `r${i}`,
      name: `Request ${i}`,
      method: ['GET', 'POST', 'PUT', 'DELETE'][i % 4],
      url: `{{base}}/items/${i}`,
      containerId: i % 3 === 0 ? '' : `f${i % 20}`,
      sortNum: i,
      headers: [{ name: 'X-I', value: String(i) }],
      body: i % 4 === 1 ? { type: 'json', raw: `{"i":${i}}` } : undefined,
    }));
    let t0 = performance.now();
    const res = importThunderJson({ client: 'Thunder Client', collectionName: 'Big', folders, requests });
    const tImport = performance.now() - t0;

    t0 = performance.now();
    const rep = writeImport(res, root, path.join(root, 'api'));
    const tWrite = performance.now() - t0;
    expect(rep.requests).toBe(500);

    t0 = performance.now();
    const tree = scanFolder(path.join(root, 'api'));
    const flat = flattenRequests(tree);
    const tScan = performance.now() - t0;
    expect(flat).toHaveLength(500);
    expect(flat.every((r) => !r.error)).toBe(true);

    t0 = performance.now();
    for (const n of flat) buildRequest(readRequest(n.file), [{ base: 'http://h' }]);
    const tBuild = performance.now() - t0;

    // Generous bounds: catches accidental O(n^2) file I/O, not micro-regressions.
    expect(tImport).toBeLessThan(2000);
    expect(tWrite).toBeLessThan(15000);
    expect(tScan).toBeLessThan(5000);
    expect(tBuild).toBeLessThan(5000);
  }, 60000);
});

describe('concurrent external file edits', () => {
  it('scanFolder never throws while another process rewrites/creates/deletes files', async () => {
    const dir = path.join(root, 'api');
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(dir, `r${i}.json`), serializeRequest(newRequest(`R${i}`)));
    const full = serializeRequest(newRequest('Churn', 'POST', 'http://x'));
    // Child process: non-atomic writes (partial content first), creates, deletes, dir churn.
    const script = `
      const fs=require('fs'),p=require('path');const d=process.argv[1];const full=process.argv[2];
      const end=Date.now()+1500;let i=0;
      while(Date.now()<end){i++;
        const f=p.join(d,'r'+(i%30)+'.json');
        fs.writeFileSync(f, full.slice(0, (i*7)%full.length));
        fs.writeFileSync(f, full);
        const t=p.join(d,'sub','tmp'+(i%5)+'.json');
        try{fs.writeFileSync(t, full);fs.unlinkSync(t);}catch{}
        const sd=p.join(d,'dir'+(i%3));
        try{fs.mkdirSync(sd);fs.writeFileSync(p.join(sd,'x.json'),full);fs.rmSync(sd,{recursive:true,force:true});}catch{}
      }`;
    const child = spawn(process.execPath, ['-e', script, dir, full], { stdio: 'ignore' });
    const done = new Promise<void>((r) => child.on('exit', () => r()));
    let scans = 0;
    let sawPartial = 0;
    const end = Date.now() + 1200;
    while (Date.now() < end) {
      const t = scanFolder(dir);
      scans++;
      const flat = flattenRequests(t);
      sawPartial += flat.filter((r) => r.error).length;
      expect(flat.length).toBeGreaterThanOrEqual(29); // r* files are never deleted, only rewritten (truncate may make one unreadable momentarily)
      await new Promise((r) => setImmediate(r));
    }
    await done;
    expect(scans).toBeGreaterThan(5);
    // After the writer stops, a rescan is clean and complete.
    const final = flattenRequests(scanFolder(dir));
    expect(final.filter((r) => r.error)).toEqual([]);
    expect(final).toHaveLength(30);
    // Partial writes are reported as error nodes (not crashes); count is informational.
    expect(sawPartial).toBeGreaterThanOrEqual(0);
  }, 20000);

  it('reading a file deleted mid-flight throws a normal ENOENT error', () => {
    const f = path.join(root, 'gone.json');
    expect(() => readRequest(f)).toThrow();
    // importPath on a vanished path throws ENOENT (callers must catch); documented behaviour.
    expect(() => importPath(path.join(root, 'vanished'))).toThrow(/ENOENT/);
  });
});

describe('Thunder edge cases', () => {
  // Was a bug: folders whose containerIds form a cycle are attached
  // to each other but never to the root, so they and every request inside them silently
  // vanish from the import (no warning). Fixed in importer (regression test).
  it('folder cycle in containerId does not hang and requests are kept', () => {
    const warns: string[] = [];
    const col = convertThunderCollection(
      { colName: 'Cyc' },
      [
        { _id: 'a', name: 'A', containerId: 'b' },
        { _id: 'b', name: 'B', containerId: 'a' },
      ],
      [{ _id: 'r', name: 'R', url: 'http://x', containerId: 'a', auth: { type: 'inherit' } }],
      (m) => warns.push(m),
    );
    // Neither folder is reachable from the root; the request must not silently disappear.
    const all = JSON.stringify(col);
    expect(all).toContain('"R"');
  });
});
