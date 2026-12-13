import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { appendDotenv, writeImport } from '../src/importers/writer';
import { assertSafeTarget, isInside } from '../src/model/safefs';
import { newRequest, slugify } from '../src/model/schema';
import { writeRequest } from '../src/model/store';
import { parseDotenv, serializeDotenv } from '../src/model/variables';
import type { ImportResult } from '../src/importers/types';

let root: string;
let outside: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-sec-'));
  outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-out-'));
});
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.rmSync(outside, { recursive: true, force: true });
});

function result(over: Partial<ImportResult> = {}): ImportResult {
  const req = newRequest('Get me');
  req.auth = { type: 'bearer', token: '$(touch /tmp/pwned)', prefix: 'Bearer' } as never;
  return {
    source: 'test',
    collections: [{ name: 'col', requests: [req], folders: [] }],
    environments: [{ name: 'dev', vars: { baseUrl: 'http://x', API_TOKEN: 'tok' }, unreadable: [] }],
    warnings: [],
    skipped: [],
    ...over,
  } as ImportResult;
}

describe('F1 symlink writes', () => {
  it('refuses to append secrets through a .env symlink', () => {
    const target = path.join(outside, 'bashrc');
    fs.writeFileSync(target, 'ORIGINAL\n');
    fs.symlinkSync(target, path.join(root, '.env'));
    expect(() => writeImport(result({ environments: [] }), root, path.join(root, 'api'))).toThrow(/symbolic link/);
    expect(fs.readFileSync(target, 'utf8')).toBe('ORIGINAL\n');
  });

  it('refuses to overwrite environments.json that is a symlink', () => {
    const target = path.join(outside, 'authorized_keys');
    fs.writeFileSync(target, 'KEEP\n');
    fs.mkdirSync(path.join(root, 'api'));
    fs.symlinkSync(target, path.join(root, 'api', 'environments.json'));
    expect(() => writeImport(result(), root, path.join(root, 'api'))).toThrow(/symbolic link/);
    expect(fs.readFileSync(target, 'utf8')).toBe('KEEP\n');
  });

  it('refuses when the api folder itself is a symlink to outside', () => {
    fs.symlinkSync(outside, path.join(root, 'api'));
    expect(() => writeImport(result(), root, path.join(root, 'api'))).toThrow();
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('writeRequest refuses a symlinked request file', () => {
    const target = path.join(outside, 'x.json');
    fs.writeFileSync(target, 'KEEP');
    fs.symlinkSync(target, path.join(root, 'r.json'));
    expect(() => writeRequest(path.join(root, 'r.json'), newRequest('r'))).toThrow(/symbolic link/);
    expect(fs.readFileSync(target, 'utf8')).toBe('KEEP');
  });

  it('assertSafeTarget rejects traversal, absolute and NUL paths', () => {
    expect(() => assertSafeTarget(root, path.join(root, '..', 'x'))).toThrow();
    expect(() => assertSafeTarget(root, '/etc/passwd')).toThrow();
    expect(() => assertSafeTarget(root, path.join(root, 'a\0b'))).toThrow();
    expect(() => assertSafeTarget(root, path.join(root, 'api', 'ok.json'))).not.toThrow();
    expect(isInside(root, path.join(root, '..'))).toBe(false);
  });

  it('a normal import still works and writes secrets quoted', () => {
    const rep = writeImport(result(), root, path.join(root, 'api'));
    expect(rep.requests).toBe(1);
    const env = fs.readFileSync(path.join(root, '.env'), 'utf8');
    expect(env).toMatch(/='\$\(touch \/tmp\/pwned\)'/);
    expect(fs.readFileSync(path.join(root, 'api', 'environments.json'), 'utf8')).not.toContain('tok');
  });
});

describe('F2 never clobber an unparseable environments.json', () => {
  it('leaves the file byte-identical', () => {
    fs.mkdirSync(path.join(root, 'api'));
    const f = path.join(root, 'api', 'environments.json');
    const bad = '{"kind":"environments","version":1,"environments":{"prod":{"a":"1"},}}';
    fs.writeFileSync(f, bad);
    const rep = writeImport(result(), root, path.join(root, 'api'));
    expect(fs.readFileSync(f, 'utf8')).toBe(bad);
    expect(rep.warnings.join('\n')).toMatch(/could not be parsed/);
  });
});

describe('F6 dotenv round trip and injection', () => {
  it('round-trips hostile values', () => {
    const m = { A: 'abc\rINJECTED=evil', B: 'x\ny', C: 'q"uo\'te', D: 'back\\slash\\n', E: '$(id) `id`', F: '' , G: ' pad '};
    expect(parseDotenv(serializeDotenv(m))).toEqual(m);
  });
  it('header lines cannot inject keys', () => {
    const out = serializeDotenv({ K: 'v' }, 'env "x"\rEVIL=1\nOTHER=2');
    expect(parseDotenv(out)).toEqual({ K: 'v' });
  });
  it('appendDotenv refuses a target outside its root', () => {
    expect(() => appendDotenv(path.join(outside, 'f'), { A: '1' }, 'h', root)).toThrow();
  });
});

describe('F9 Windows reserved names', () => {
  it('suffixes device names', () => {
    expect(slugify('CON')).toBe('con-_');
    expect(slugify('nul.json')).toBe('nul.json-_');
    expect(slugify('Lpt1')).toBe('lpt1-_');
    expect(slugify('console')).toBe('console');
    expect(slugify('../../etc/passwd')).toBe('etc-passwd');
  });
});
