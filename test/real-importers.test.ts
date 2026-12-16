/**
 * Importers against real, public Thunder Client / Postman files (test/fixtures/real, see its README).
 * The fixtures are untrusted data: they are only parsed as JSON here, never executed.
 *
 * For every fixture: no crash, request count == source item count (no silent skip), every lossy
 * conversion is reported, written output passes schema validation and holds no literal secrets.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { detectKind, importPath } from '../src/importers';
import { convertPostmanTestScript, convertThunderTest, ExpectBuilder } from '../src/importers/assertions';
import { convertThunderRequest } from '../src/importers/thunder';
import { countRequests, ImportFolder, ImportResult } from '../src/importers/types';
import { writeImport } from '../src/importers/writer';
import { ApiRequest, parseRequest, serializeRequest } from '../src/model/schema';
import { parseDotenv } from '../src/model/variables';

/* eslint-disable @typescript-eslint/no-explicit-any */
const FX = path.join(__dirname, 'fixtures', 'real');
const readJson = (p: string): any => JSON.parse(fs.readFileSync(p, 'utf8'));
const list = (d: string) => fs.readdirSync(path.join(FX, d)).sort().map((f) => path.join(FX, d, f));

const THUNDER_EXPORTS = list('thunder/exports');
const THUNDER_DIRS = list('thunder/dirs');
const POSTMAN = list('postman');

function all(res: ImportResult): ApiRequest[] {
  const out: ApiRequest[] = [];
  const walk = (f: ImportFolder) => {
    out.push(...f.requests);
    f.folders.forEach(walk);
  };
  res.collections.forEach(walk);
  return out;
}
const total = (res: ImportResult) => res.collections.reduce((n, c) => n + countRequests(c), 0);
const byName = (res: ImportResult, name: string) => {
  const r = all(res).find((x) => x.name === name);
  if (!r) throw new Error(`request "${name}" not found`);
  return r;
};
const warnsFor = (res: ImportResult, name: string) => res.warnings.filter((w) => w.startsWith(`"${name}":`));

/** Source-side counts computed directly from the raw JSON (independent of the importer). */
function postmanLeaves(items: any[]): any[] {
  const out: any[] = [];
  for (const it of items ?? []) {
    if (Array.isArray(it?.item)) out.push(...postmanLeaves(it.item));
    else if (it && it.request !== undefined) out.push(it);
  }
  return out;
}
function thunderSourceRequests(file: string): any[] {
  const d = readJson(file);
  return Array.isArray(d) ? d.flatMap((x: any) => x?.requests ?? []) : d.requests ?? [];
}

const tmpDirs: string[] = [];
afterAll(() => tmpDirs.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

/** Literal secrets the writer must move out of request files. */
function literalSecrets(res: ImportResult): string[] {
  const out: string[] = [];
  const lit = (v: string | undefined) => v && !/\{\{[^}]+\}\}/.test(v) && out.push(v);
  for (const r of all(res)) {
    if (r.auth.type === 'basic') lit(r.auth.password);
    if (r.auth.type === 'bearer') lit(r.auth.token);
    if (r.auth.type === 'oauth2') lit(r.auth.clientSecret);
    for (const h of r.headers) if (/^(authorization|cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token)$/i.test(h.name)) lit(h.value.replace(/^(Bearer|Basic|Token)\s+/i, ''));
  }
  return out;
}

/** Writes the import into a temp workspace and checks every written request file. */
function writeAndCheck(res: ImportResult): { api: string; ws: string; files: string[] } {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-realfx-'));
  tmpDirs.push(ws);
  const secrets = literalSecrets(structuredClone(res));
  const rep = writeImport(structuredClone(res), ws, path.join(ws, 'api'));
  expect(rep.requests).toBe(total(res));
  const files = (rep.files ?? []).filter((f) => !f.endsWith('environments.json'));
  expect(files).toHaveLength(total(res));
  const tmpl = (v: string) => v === '' || /^\{\{[^{}]+\}\}$/.test(v);
  for (const f of files) {
    const text = fs.readFileSync(f, 'utf8');
    let r!: ApiRequest;
    expect(() => (r = parseRequest(text)), f).not.toThrow(); // schema validation of the written file
    // Credential fields only ever hold {{VAR}} placeholders (or nothing) after the write.
    if (r.auth.type === 'basic') expect(tmpl(r.auth.password), f).toBe(true);
    if (r.auth.type === 'bearer') expect(tmpl(r.auth.token), f).toBe(true);
    if (r.auth.type === 'oauth2') expect(tmpl(r.auth.clientSecret), f).toBe(true);
    for (const h of r.headers) {
      if (/^(authorization|cookie|x-api-key|api-key|apikey|x-auth-token|x-access-token)$/i.test(h.name) && h.value) {
        expect(/\{\{[^}]+\}\}/.test(h.value), `${f}: ${h.name}`).toBe(true);
      }
    }
  }
  if (secrets.length) {
    const env = parseDotenv(fs.readFileSync(path.join(ws, '.env'), 'utf8'));
    for (const sec of secrets) expect(Object.values(env)).toContain(sec);
  }
  return { api: path.join(ws, 'api'), ws, files };
}

describe('real fixtures inventory', () => {
  it('has a varied set of Thunder and Postman files, each documented in the README', () => {
    expect(THUNDER_EXPORTS.length + THUNDER_DIRS.length).toBeGreaterThanOrEqual(8);
    expect(POSTMAN.length).toBeGreaterThanOrEqual(8);
    const readme = fs.readFileSync(path.join(FX, 'README.md'), 'utf8');
    for (const f of [...THUNDER_EXPORTS, ...POSTMAN]) expect(readme).toContain('`' + path.relative(FX, f) + '`');
    for (const d of THUNDER_DIRS) expect(readme).toContain('`' + path.relative(FX, d) + '/`');
  });

  it('fixtures are sanitized: no JWTs or common live-key shapes', () => {
    const files = [...THUNDER_EXPORTS, ...POSTMAN, ...THUNDER_DIRS.flatMap((d) => fs.readdirSync(d).map((f) => path.join(d, f)))];
    for (const f of files) {
      const t = fs.readFileSync(f, 'utf8');
      expect(/eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/.test(t), f).toBe(false);
      expect(/AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|sk_live_|xox[bp]-|-----BEGIN [A-Z ]*PRIVATE KEY/.test(t), f).toBe(false);
    }
  });
});

describe.each(THUNDER_EXPORTS.map((f) => [path.relative(FX, f), f]))('Thunder export %s', (_n, file) => {
  const res = importPath(file);
  const src = readJson(file);

  it('is detected and imported without being skipped', () => {
    expect(detectKind(src)).toBe('thunder-export');
    expect(res.skipped).toEqual([]);
  });

  it('request count matches the source (no silent skip)', () => {
    expect(total(res)).toBe(thunderSourceRequests(file).length);
    if (src.environmentName) expect(res.environments).toHaveLength(1);
  });

  it('every Thunder test is either converted or reported', () => {
    // Grouped by name: real exports reuse request names across folders.
    const names = new Set<string>(thunderSourceRequests(file).map((raw: any) => raw.name || raw.url || 'Untitled'));
    for (const name of names) {
      const n = thunderSourceRequests(file)
        .filter((raw: any) => (raw.name || raw.url || 'Untitled') === name)
        .reduce((k: number, raw: any) => k + (raw.tests ?? []).length, 0);
      const converted = all(res)
        .filter((r) => r.name === name)
        .reduce((k, r) => k + (r.expect?.status !== undefined ? 1 : 0) + (r.expect?.maxTimeMs !== undefined ? 1 : 0) + (r.expect?.assertions?.length ?? 0), 0);
      const reported = warnsFor(res, name)
        .map((x) => /(\d+) test assertion\(s\) could not be converted/.exec(x))
        .reduce((k, m) => k + (m ? Number(m[1]) : 0), 0);
      expect(converted + reported, name).toBe(n);
    }
  });

  it('writes schema-valid files with no literal secrets', () => {
    writeAndCheck(res);
  });
});

describe.each(THUNDER_DIRS.map((d) => [path.relative(FX, d), d]))('Thunder data folder %s', (_n, dir) => {
  const res = importPath(dir);

  it('imports every saved request, grouped by collection', () => {
    expect(res.skipped).toEqual([]);
    const reqs = readJson(path.join(dir, 'thunderclient.json'));
    const cols = readJson(path.join(dir, 'thunderCollection.json'));
    expect(total(res)).toBe(reqs.length);
    const known = new Set(cols.map((c: any) => c._id));
    const orphans = reqs.some((r: any) => !known.has(r.colId));
    expect(res.collections).toHaveLength(cols.length + (orphans ? 1 : 0));
  });

  it('activity history is reported, not dropped silently', () => {
    const act = path.join(dir, 'thunderActivity.json');
    const n = fs.existsSync(act) ? readJson(act).length : 0;
    const w = res.warnings.find((x) => x.startsWith('thunderActivity.json:'));
    if (n) expect(w).toContain(`${n} request(s)`);
    else expect(w).toBeUndefined();
  });

  it('writes schema-valid files with no literal secrets', () => {
    writeAndCheck(res);
  });
});

describe.each(POSTMAN.map((f) => [path.relative(FX, f), f]))('Postman %s', (_n, file) => {
  const res = importPath(file);
  const src = readJson(file);
  const v1 = !src.info;

  it('is detected; v1 collections are refused with an accurate message', () => {
    if (v1) {
      expect(detectKind(src)).toBe('postman-v1-collection');
      expect(res.skipped).toHaveLength(1);
      expect(res.skipped[0]).toMatch(/Postman v1 collection format is not supported; re-export .* v2\.1/);
      expect(res.collections).toEqual([]);
      return;
    }
    expect(detectKind(src)).toBe('postman-collection');
    expect(res.skipped).toEqual([]);
  });

  it('request count matches the source (no silent skip)', () => {
    if (v1) return;
    expect(total(res)).toBe(postmanLeaves(src.item).length);
  });

  it('every lossy feature is reported against the right request', () => {
    if (v1) return;
    const SUPPORTED = new Set(['digest', 'awsv4', 'noauth', 'basic', 'bearer', 'apikey', 'inherit']);
    for (const it of postmanLeaves(src.item)) {
      const name = it.name || 'Untitled';
      const w = warnsFor(res, name).join('\n');
      const req = typeof it.request === 'object' ? it.request : {};
      const events = (it.event ?? []).filter((e: any) => (e?.script?.exec ?? []).join('\n').trim());
      if (events.some((e: any) => e.listen === 'prerequest')) expect(w, name).toMatch(/pre-request script (converted to pw\.\*|kept as a pw\.\* script, but uses unsupported: \S)/);
      if (events.length) {
        // either fully converted into checks (no warning) or kept as a pw.* script and reported
        const r = byName(res, name);
        expect((/script (converted to pw\.\*|kept as a pw\.\* script)/.test(w) && !!r.scripts) || !!r.expect, name).toBe(true);
      }
      // File fields: mapped with their path (and reported), or skipped and reported when they have no path.
      const fileFields = (req.body?.mode === 'formdata' ? req.body.formdata : []).filter((f: any) => f?.type === 'file');
      const srcs = (f: any) => (Array.isArray(f.src) ? f.src.filter((x: unknown) => typeof x === 'string' && x) : typeof f.src === 'string' && f.src ? [f.src] : []);
      const mapped = fileFields.reduce((n: number, f: any) => n + srcs(f).length, 0);
      const noPath = fileFields.filter((f: any) => !srcs(f).length).length;
      if (mapped) {
        expect(w, name).toContain(`${mapped} file upload(s) imported with the original path`);
        expect(byName(res, name).body.form!.filter((f) => f.type === 'file')).toHaveLength(mapped);
      }
      if (noPath) expect(w, name).toContain(`${noPath} file field(s) in form-data have no file path; skipped`);
      const at = req.auth?.type;
      if (at && !SUPPORTED.has(at)) {
        if (at === 'oauth2' && byName(res, name).auth.type === 'oauth2') continue;
        expect(w, name).toContain(`auth type "${at}"`);
      }
      if ((it.response ?? []).length) expect(w, name).toContain(`${it.response.length} saved example response(s)`);
    }
    const folderScripts = (items: any[]): number =>
      (items ?? []).reduce((n, it) => n + (Array.isArray(it?.item) ? ((it.event ?? []).some((e: any) => (e?.script?.exec ?? []).join('').trim()) ? 1 : 0) + folderScripts(it.item) : 0), 0);
    expect(res.warnings.filter((x) => /^Folder ".*folder-level script/.test(x))).toHaveLength(folderScripts(src.item));
  });

  it('writes schema-valid files with no literal secrets', () => {
    if (v1) return;
    writeAndCheck(res);
  });
});

describe('real fixtures: specific conversions', () => {
  it('Thunder: newer "clientName" exports are recognized; baseUrl is applied to relative URLs', () => {
    const res = importPath(path.join(FX, 'thunder/exports/acebase.json'));
    expect(res.collections[0].name).toBe('AceBase Server API');
    expect(byName(res, 'Sign In').url).toBe('{{base_url}}/auth/{{dbname}}/signin');
    const lab = importPath(path.join(FX, 'thunder/exports/lab-assistant.json'));
    expect(byName(lab, '/heartbeat').url).toBe('http://[::1]:5000/heartbeat');
    // Absolute / variable-prefixed URLs are left alone.
    const noir = importPath(path.join(FX, 'thunder/dirs/noir'));
    expect(all(noir).map((r) => r.url).sort()).toEqual(['https://api.example.com/users', '{{baseUrl}}/users']);
  });

  it('Thunder: "formencoded" bodies (real exports) are imported, not dropped', () => {
    const res = importPath(path.join(FX, 'thunder/exports/itrk.json'));
    const r = byName(res, 'Get Account List');
    expect(r.url).toBe('{{url}}');
    expect(r.body.type).toBe('form-urlencoded');
    expect(r.body.form?.[0].name).toBe('xml');
    expect(res.warnings.join('\n')).not.toMatch(/formencoded/);
    expect(r.expect?.status).toBe(200);
    expect(all(res).filter((x) => x.name === 'Get Account List').flatMap((x) => x.expect?.assertions ?? [])).toContainEqual({ source: 'json', path: '$.response.status', op: 'equals', value: 'success' });
  });

  it('Thunder: json-query equal/notequal/istype, isjson, response time and Content-Type map to expect', () => {
    const a = importPath(path.join(FX, 'thunder/exports/arduiraz.json'));
    expect(byName(a, '👤 Obtener Datos Personales').expect).toEqual({
      status: 200,
      assertions: [
        { source: 'json', path: '$.error', op: 'equals', value: false },
        { source: 'json', path: '$.data.nombres', op: 'notEquals', value: null },
      ],
    });
    expect(byName(a, '📊 Obtener Calificaciones').expect!.assertions![0]).toEqual({ source: 'json', path: '$.dataParciales', op: 'type', value: 'object' });
    expect(warnsFor(a, '🔑 Obtener Session ID')).toEqual(['"🔑 Obtener Session ID": 1 test assertion(s) could not be converted; skipped: set-env-var json.session sessionId.']);
    const b = importPath(path.join(FX, 'thunder/exports/bed-covid.json'));
    expect(byName(b, 'Check Available Bed').expect).toEqual({
      status: 200,
      maxTimeMs: 4000,
      assertions: [
        { source: 'json', path: '$', op: 'exists' },
        { source: 'json', path: '$.status', op: 'equals', value: 'OK' },
        { source: 'json', path: '$.message', op: 'equals', value: 'Data ditemukan' },
      ],
    });
    const l = importPath(path.join(FX, 'thunder/exports/lseg-rdp.json'));
    expect(byName(l, 'ESG - Basic').expect).toEqual({ status: 200, assertions: [{ source: 'header', name: 'content-type', op: 'equals', value: 'application/json; charset=utf-8' }] });
    const c = importPath(path.join(FX, 'thunder/exports/chionophile.json'));
    expect(c.warnings.join('\n')).toMatch(/res-body schema/);
  });

  it('Postman: oauth2 client_credentials maps to oauth2 auth; the secret is scrubbed to a {{var}} on write', () => {
    const res = importPath(path.join(FX, 'postman/iris-oauth2.postman_collection.json'));
    const r = byName(res, 'Access Protected Resources using Client Credentials');
    expect(r.auth).toMatchObject({ type: 'oauth2', grant: 'client_credentials', tokenUrl: expect.stringMatching(/^https:\/\/webserver\.example\.com\//), scope: 'my/scope', clientAuth: 'basic', clientSecret: 'REDACTED_CLIENTSECRET' });
    expect(res.warnings).toEqual([]);
    const { files, ws } = writeAndCheck(res);
    const written = parseRequest(fs.readFileSync(files[0], 'utf8'));
    const ref = written.auth.type === 'oauth2' ? written.auth.clientSecret : '';
    expect(ref).toMatch(/^\{\{[A-Z0-9_]+\}\}$/);
    expect(parseDotenv(fs.readFileSync(path.join(ws, '.env'), 'utf8'))[ref.slice(2, -2)]).toBe('REDACTED_CLIENTSECRET');
  });

  it('Postman: other oauth2 grants are reported precisely', () => {
    const m = importPath(path.join(FX, 'postman/mrlonis-oauth2-authorization-server.postman_collection.json'));
    expect(m.warnings.join('\n')).toMatch(/auth type "oauth2" with grant "authorization_code_with_pkce" is not supported/);
    const s = importPath(path.join(FX, 'postman/shark-oauth2.postman_collection.json'));
    expect(s.warnings.join('\n')).toMatch(/auth type "oauth2" with grant "authorization_code" is not supported/);
    const w = importPath(path.join(FX, 'postman/wth-fhir-iot-medtech.postman_collection.json'));
    expect(w.warnings.join('\n')).toMatch(/grant "authorization_code" \(Postman's default; grant not set\)/);
  });

  it('Postman: simple pm.expect / pm.test scripts become assertions; the rest is reported', () => {
    const g = importPath(path.join(FX, 'postman/node-express-graphql.postman_collection.json'));
    for (const r of all(g)) expect(r.expect).toEqual({ assertions: [{ source: 'json', path: '$.errors', op: 'notExists' }] });
    expect(g.warnings).toEqual([]);
    const h = importPath(path.join(FX, 'postman/hmcts-darts.postman_collection.json'));
    // Scripts that are not pure simple assertions are kept whole as pw.* post scripts (never partially converted).
    const posts = all(h).map((r) => r.scripts?.post ?? '').filter(Boolean);
    expect(posts.some((p) => p.includes('hearing_date') && p.includes('pw.expect') && !/\bpm\./.test(p))).toBe(true);
    expect(h.warnings.join('\n')).toMatch(/post-request \(test\) script (converted to pw\.\*|kept as a pw\.\* script)/);
    const mms = importPath(path.join(FX, 'postman/mms-artifacts.postman_collection.json'));
    expect(all(mms).flatMap((r) => r.expect?.assertions ?? [])).toContainEqual({ source: 'json', path: '$.orgs[0].id', op: 'equals', value: 'art' });
  });

  it('Postman: scripts with control flow are never partially converted', () => {
    const r = importPath(path.join(FX, 'postman/restdb.postman_collection.json'));
    expect(r.warnings.join('\n')).toContain('"Insert record": post-request (test) script converted to pw.*');
    const ins = all(r).find((q) => q.name === 'Insert record')!;
    expect(ins.scripts?.post).toMatch(/pw\./);
    expect(ins.expect?.assertions ?? []).toEqual([]);
  });

  it('Postman: collection-level apikey auth is inherited as a header', () => {
    const r = importPath(path.join(FX, 'postman/restdb.postman_collection.json'));
    for (const q of all(r)) expect(q.headers).toContainEqual({ name: '{{apiKeyHeader}}', value: '{{apiKey}}' });
  });
});

describe('Thunder oauth2 shape (field names from the v3.2.7 bundle, docs/THUNDER_FORMAT.md)', () => {
  const warn: string[] = [];
  const conv = (auth: any) => convertThunderRequest({ name: 'Tok', url: 'https://api.example.com/x', method: 'GET', auth }, [], (m) => warn.push(m));

  it('client_credentials maps to oauth2 auth', () => {
    const r = conv({
      type: 'oauth2',
      oauth2: {
        grantType: 'client_credentials',
        tokenUrl: 'https://auth.example.com/token',
        clientId: 'cid',
        clientSecret: 'lit-secret',
        clientAuth: 'in-body',
        scope: 'read',
        audience: 'https://api.example.com',
        resource: 'r1',
        extraParams: [
          { name: 'a', value: '1' },
          { name: 'b', value: '2', sendIn: 'header' },
          { name: 'c', value: '3', sendTo: 'authorize' },
        ],
      },
    });
    expect(r.auth).toEqual({
      type: 'oauth2',
      grant: 'client_credentials',
      tokenUrl: 'https://auth.example.com/token',
      clientId: 'cid',
      clientSecret: 'lit-secret',
      clientAuth: 'body',
      scope: 'read',
      audience: 'https://api.example.com',
      extraParams: [{ name: 'resource', value: 'r1' }, { name: 'a', value: '1' }],
    });
    expect(warn.pop()).toBe('"Tok": oauth2 extra token parameter(s) sent outside the request body are not supported; skipped: b (in header).');
    expect(() => parseRequest(serializeRequest(r))).not.toThrow();
  });

  it('other grants and missing token URL warn and import with no auth', () => {
    expect(conv({ type: 'oauth2', oauth2: { grantType: 'password', tokenUrl: 'https://a' } }).auth).toEqual({ type: 'none' });
    expect(warn.pop()).toMatch(/grant "password" is not supported \(only client_credentials\)/);
    expect(conv({ type: 'oauth2', oauth2: { grantType: 'client_credentials' } }).auth).toEqual({ type: 'none' });
    expect(warn.pop()).toMatch(/not supported without a token URL/);
  });
});

describe('test conversion units', () => {
  it('Thunder: unconvertible tests return false (never guessed)', () => {
    const eb = new ExpectBuilder();
    for (const t of [
      { type: 'json-query', custom: 'json.items.length', action: '>', value: '0' },
      { type: 'json-query', custom: 'json.items.length', action: 'equal', value: '2' },
      { type: 'json-query', custom: 'json.a', action: 'regex', value: '^x' },
      { type: 'res-body', action: 'schema', value: '{}' },
      { type: 'set-env-var', custom: 'json.t', action: 'setto', value: '{{t}}' },
      { type: 'res-code', action: '<', value: '400' },
      { type: 'custom-header', custom: '', action: 'equal', value: 'x' },
    ]) {
      expect(convertThunderTest(t, eb)).toBe(false);
    }
    expect(eb.assertions).toEqual([]);
  });

  it('Postman: recognized statements convert; nothing is evaluated', () => {
    const eb = new ExpectBuilder();
    const r = convertPostmanTestScript(
      [
        '// comment',
        'var jsonData = pm.response.json();',
        'pm.test("Status code is 201", function () {',
        '    pm.response.to.have.status(201);',
        '});',
        "pm.test('t', () => pm.expect(pm.response.responseTime).to.be.below(500));",
        "pm.expect(jsonData.data[0]['user id']).to.eql(42);",
        'pm.expect(jsonData.name).to.include("ann");',
        "pm.expect(jsonData.items).to.be.an('array');",
        'pm.expect(pm.response.headers.get("Content-Type")).to.include("json");',
        'pm.expect(pm.response.text()).to.not.include("error");',
        'pm.environment.set("x", jsonData.id);',
        "require('child_process').execSync('touch /tmp/pwned');",
      ].join('\n'),
      eb,
    );
    expect(r).toMatchObject({ converted: 7, leftover: 2, unsafe: false });
    expect(eb.status).toBe(201);
    expect(eb.maxTimeMs).toBe(499);
    expect(eb.assertions).toEqual([
      { source: 'json', path: '$.data[0]["user id"]', op: 'equals', value: 42 },
      { source: 'json', path: '$.name', op: 'contains', value: 'ann' },
      { source: 'json', path: '$.items', op: 'type', value: 'array' },
      { source: 'header', name: 'Content-Type', op: 'contains', value: 'json' },
      { source: 'body', op: 'notContains', value: 'error' },
    ]);
    expect(fs.existsSync('/tmp/pwned')).toBe(false);
  });

  it('Postman: control flow makes the whole script unconvertible', () => {
    const eb = new ExpectBuilder();
    const r = convertPostmanTestScript('if (pm.environment.get("CI")) {\n pm.response.to.have.status(401);\n} else {\n pm.response.to.have.status(200);\n}', eb);
    expect(r.unsafe).toBe(true);
    expect(eb.status).toBeUndefined();
  });
});
