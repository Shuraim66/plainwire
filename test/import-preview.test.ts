import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planImports, writeImport } from '../src/importers/writer';
import { ImportResult } from '../src/importers/types';
import { newRequest } from '../src/model/schema';
import { emptyEnvironments, serializeEnvironments } from '../src/model/environments';
import { importReportHtml } from '../src/ui/importReportView';

const TOKEN = 'literal-bearer-token-abcdef123456';
const ENV_SECRET = 'env-secret-value-987654';

function result(source: string, colName = 'Pets API'): ImportResult {
  const a = { ...newRequest('List pets', 'GET', '{{base}}/pets'), auth: { type: 'bearer' as const, token: TOKEN } };
  const b = newRequest('Get pet', 'GET', '{{base}}/pets/1');
  const c = newRequest('List pets', 'GET', '{{base}}/pets?x=1');
  return {
    source,
    collections: [{ name: colName, requests: [a, b, c], folders: [{ name: 'Admin', requests: [newRequest('Stats', 'GET', '{{base}}/stats')], folders: [] }] }],
    environments: [{ name: 'dev', vars: { base: 'http://localhost', api_key: ENV_SECRET }, unreadable: [] }],
    warnings: ['example warning'],
    skipped: ['skipped item'],
    dotenvHints: ['OAUTH_CLIENT_ID'],
  };
}

function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string) => {
    for (const n of fs.readdirSync(d)) {
      const f = path.join(d, n);
      if (fs.statSync(f).isDirectory()) walk(f);
      else out[path.relative(dir, f)] = fs.readFileSync(f, 'utf8');
    }
  };
  walk(dir);
  return out;
}

function workspace() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-prev-'));
  const api = path.join(root, 'api');
  // Pre-existing state the import must not clobber.
  fs.mkdirSync(path.join(api, 'pets-api'), { recursive: true });
  fs.writeFileSync(path.join(api, 'pets-api', 'keep.json'), '{"kind":"request","version":1,"name":"keep","method":"GET","url":"u"}');
  fs.writeFileSync(path.join(api, 'environments.json'), serializeEnvironments({ ...emptyEnvironments(), environments: { dev: { base: 'http://old' } } }));
  fs.writeFileSync(path.join(root, '.env'), 'PETS_API_KEEP=1\n');
  return { root, api };
}

const strip = (r: ReturnType<typeof writeImport>) => {
  const rest: Partial<typeof r> = { ...r };
  delete rest.dryRun;
  return rest;
};

describe('import preview (dry run)', () => {
  it('writes nothing and does not mutate the input', () => {
    const { root, api } = workspace();
    const before = snapshot(root);
    const r = result('pets.json');
    const copy = structuredClone(r);
    const [plan] = planImports([r], root, api);
    expect(snapshot(root)).toEqual(before);
    expect(r).toEqual(copy);
    expect(plan.dryRun).toBe(true);
    expect(plan.requests).toBe(4);
    expect(plan.renamed).toEqual([
      { kind: 'collection', from: 'pets-api', to: 'pets-api-2' },
      { kind: 'environment', from: 'dev', to: 'dev-2' },
    ]);
    expect(plan.bytes).toBeGreaterThan(100);
    expect(JSON.stringify(plan)).not.toContain(TOKEN);
    expect(JSON.stringify(plan)).not.toContain(ENV_SECRET);
  });

  it('plans exactly what the real import then writes (paths, renames, .env keys)', () => {
    const { root, api } = workspace();
    const [plan] = planImports([result('pets.json')], root, api);
    const real = writeImport(result('pets.json'), root, api);
    expect(strip(plan)).toEqual(real);
    expect(real.files!.every((f) => fs.existsSync(f))).toBe(true);
    // Same-named requests got unique files in the plan too.
    expect(plan.files!.map((f) => path.relative(api, f))).toContain(path.join('pets-api-2', 'list-pets-2.json'));
    // Nothing pre-existing was overwritten.
    expect(fs.readFileSync(path.join(api, 'pets-api', 'keep.json'), 'utf8')).toContain('"keep"');
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toMatch(/^PETS_API_KEEP=1\n/);
  });

  it('shares planned names across several sources like a sequential import', () => {
    const a = workspace();
    const b = workspace();
    const plans = planImports([result('one.json'), result('two.json')], a.root, a.api);
    const reals = [writeImport(result('one.json'), b.root, b.api), writeImport(result('two.json'), b.root, b.api)];
    const rel = (root: string, r: ReturnType<typeof writeImport>) => JSON.parse(JSON.stringify(strip(r)).split(root).join('<root>'));
    expect(plans.map((p) => rel(a.root, p))).toEqual(reals.map((r) => rel(b.root, r)));
    expect(plans[1].renamed).toEqual([
      { kind: 'collection', from: 'pets-api', to: 'pets-api-3' },
      { kind: 'environment', from: 'dev', to: 'dev-3' },
    ]);
    // The second source's secrets are already planned by the first: nothing new for .env.
    expect(plans[1].secrets!.find((s) => s.environment === undefined)?.added).toEqual([]);
  });

  it('refuses unsafe targets in the preview, as the real import does', () => {
    const { root } = workspace();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-out-'));
    fs.symlinkSync(outside, path.join(root, 'linked'));
    expect(() => planImports([result('x.json')], root, path.join(root, 'linked'))).toThrow(/symbolic link|outside/);
    expect(fs.readdirSync(outside)).toEqual([]);
  });

  it('keeps an unparseable environments.json untouched in plan and import', () => {
    const { root, api } = workspace();
    fs.writeFileSync(path.join(api, 'environments.json'), '{ broken');
    const [plan] = planImports([result('x.json')], root, api);
    expect(plan.warnings.some((w) => /could not be parsed/.test(w))).toBe(true);
    expect(plan.files!.some((f) => f.endsWith('environments.json'))).toBe(false);
    writeImport(result('x.json'), root, api);
    expect(fs.readFileSync(path.join(api, 'environments.json'), 'utf8')).toBe('{ broken');
  });
});

describe('import preview html', () => {
  const assets = { cspSource: 'vscode-resource:', baseCss: 'b.css', importCss: 'i.css' };
  it('preview has Import/Cancel, a nonce-only script and future-tense wording, without secrets', () => {
    const { root, api } = workspace();
    const [plan] = planImports([result('pets.json')], root, api);
    const html = importReportHtml({ root, entries: [{ source: 'pets.json', report: plan }], skippedSources: [], preview: true }, { ...assets, nonce: 'abc123' });
    expect(html).toContain("script-src 'nonce-abc123'");
    expect(html).toContain('<script nonce="abc123">');
    expect(html).toMatch(/data-act="import">Import<\/button>/);
    expect(html).toMatch(/data-act="cancel">Cancel<\/button>/);
    expect(html).toContain('Files to write (');
    expect(html).toContain('Conflicts (2)');
    expect(html).toContain('<code>pets-api-2</code>');
    expect(html).toContain('Nothing has been written yet.');
    expect(html).not.toContain(TOKEN);
    expect(html).not.toContain(ENV_SECRET);
    expect(html).not.toMatch(/innerHTML/);
  });
  it('report has no script and past-tense wording; notice is escaped', () => {
    const { root, api } = workspace();
    const real = writeImport(result('pets.json'), root, api);
    const html = importReportHtml({ root, entries: [{ source: 'pets.json', report: real }], skippedSources: [], notice: '<b>changed</b>' }, assets);
    expect(html).not.toContain('<script');
    expect(html).not.toContain('script-src');
    expect(html).toContain('Files written (');
    expect(html).toContain('&lt;b&gt;changed&lt;/b&gt;');
    expect(html).not.toContain('data-act');
  });
});

describe('re-import warning (-2 copies)', () => {
  it('a second import of the same collection/environment is flagged before writing', async () => {
    const { reimportWarning } = await import('../src/ui/importReportView');
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-reimp-'));
    const api = path.join(root, 'api');
    const [first] = planImports([result('pets.json')], root, api);
    expect(reimportWarning(first.renamed ?? [])).toBeUndefined();
    writeImport(result('pets.json'), root, api);
    const [again] = planImports([result('pets.json')], root, api);
    const w = reimportWarning(again.renamed ?? [])!;
    expect(w).toContain('re-import');
    expect(w).toContain('collection "pets-api" would be added as "pets-api-2"');
    expect(w).toContain('environment "dev" would be added as "dev-2"');
    expect(w).toContain('Nothing is overwritten');
  });
  it('lists at most five names', async () => {
    const { reimportWarning } = await import('../src/ui/importReportView');
    const r = Array.from({ length: 7 }, (_, i) => ({ kind: 'collection' as const, from: 'c' + i, to: 'c' + i + '-2' }));
    expect(reimportWarning(r)).toContain('and 2 more');
  });
});
