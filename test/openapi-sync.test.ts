/* eslint-disable @typescript-eslint/no-explicit-any -- spec fixtures are free-form JSON */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { importOpenApiText } from '../src/importers/openapi';
import { writeImport } from '../src/importers/writer';
import { formatSyncPlan, syncOpenApi } from '../src/importers/sync';
import { parseRequest, serializeRequest } from '../src/model/schema';

function spec(over: (s: any) => void = () => {}): string {
  const s: any = {
    openapi: '3.0.3',
    info: { title: 'Pets', version: '1' },
    servers: [{ url: 'https://api.example.com/v1' }],
    paths: {
      '/pets': {
        get: { operationId: 'listPets', tags: ['pets'], summary: 'List pets', parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer' }, example: 10 }], responses: { '200': { description: 'ok' } } },
        post: { operationId: 'createPet', tags: ['pets'], summary: 'Create pet', requestBody: { content: { 'application/json': { example: { name: 'Fido' } } } }, responses: { '201': { description: 'ok' } } },
      },
      '/pets/{id}': {
        get: { operationId: 'getPet', tags: ['pets'], summary: 'Get pet', parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }], responses: { '200': { description: 'ok' } } },
      },
    },
  };
  over(s);
  return JSON.stringify(s);
}

async function setup() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-sync-'));
  const apiDir = path.join(root, 'plainwire');
  const rep = writeImport(await importOpenApiText(spec(), 'pets.json'), root, apiDir);
  const col = rep.collections[0].dir;
  const file = (n: string) => rep.files!.find((f) => path.basename(f) === n)!;
  return { root, col, file };
}
const read = (f: string) => parseRequest(fs.readFileSync(f, 'utf8'));
const edit = (f: string, fn: (r: ReturnType<typeof read>) => void) => {
  const r = read(f);
  fn(r);
  fs.writeFileSync(f, serializeRequest(r));
};

describe('OpenAPI origin', () => {
  it('import stamps origin with op, operationId and base hashes; schema round-trips', async () => {
    const { file } = await setup();
    const r = read(file('list-pets.json'));
    expect(r.origin).toMatchObject({ source: 'openapi', op: 'GET /pets', operationId: 'listPets' });
    expect(Object.keys(r.origin!.base!)).toEqual(['method', 'url', 'params', 'headers', 'body', 'auth', 'docs']);
    expect(parseRequest(serializeRequest(r))).toEqual(r);
    expect(() => parseRequest(JSON.stringify({ ...JSON.parse(serializeRequest(r)), origin: { source: 'x', op: 'a' } }))).toThrow(/origin.source/);
  });
});

describe('syncOpenApi', () => {
  it('unchanged spec: nothing to do, no writes', async () => {
    const { root, col } = await setup();
    const before = fs.readdirSync(col, { recursive: true }).map(String).sort();
    const plan = syncOpenApi(await importOpenApiText(spec(), 'pets.json'), col, root, { apply: true });
    expect(plan.items.map((i) => i.action)).toEqual(['unchanged', 'unchanged', 'unchanged']);
    expect(fs.readdirSync(col, { recursive: true }).map(String).sort()).toEqual(before);
  });

  it('takes spec changes on untouched fields, keeps user edits, reports real conflicts, adds and never deletes', async () => {
    const { root, col, file } = await setup();
    // user edits: list-pets params (a field the spec will also change) and get-pet docs (spec leaves docs alone)
    edit(file('list-pets.json'), (r) => (r.params[0].value = '99'));
    edit(file('get-pet.json'), (r) => {
      r.docs = 'my notes';
      r.expect = { status: 200 };
      r.mock = { status: 200, body: '{"id":1}' };
      r.name = 'Fetch one pet';
    });
    const next = spec((s) => {
      s.paths['/pets'].get.parameters[0].example = 20; // conflicts with the user's 99
      s.paths['/pets'].post.requestBody.content['application/json'].example = { name: 'Rex', age: 3 }; // untouched -> update
      s.paths['/pets/{id}'].get.parameters.push({ name: 'X-Trace', in: 'header', schema: { type: 'string' }, example: 't1' }); // untouched headers -> update
      s.paths['/owners'] = { get: { operationId: 'listOwners', tags: ['owners'], responses: { '200': { description: 'ok' } } } }; // new
    });
    const result = await importOpenApiText(next, 'pets.json');
    const snapshot = JSON.stringify(result);

    const preview = syncOpenApi(result, col, root);
    expect(JSON.stringify(result)).toBe(snapshot); // input not mutated
    expect(JSON.stringify(read(file('create-pet.json')).body)).toContain('Fido'); // preview wrote nothing
    const applied = syncOpenApi(result, col, root, { apply: true });
    expect(applied.items).toEqual(preview.items); // preview equals what was applied

    const byOp = Object.fromEntries(applied.items.map((i) => [i.op, i]));
    expect(byOp['GET /pets']).toMatchObject({ action: 'conflict', conflicts: ['params'] });
    expect(read(file('list-pets.json')).params[0].value).toBe('99'); // user's value kept
    expect(byOp['POST /pets']).toMatchObject({ action: 'update', updated: ['body'] });
    expect(JSON.stringify(read(file('create-pet.json')).body)).toMatch(/Rex.*age.*3/);
    expect(byOp['GET /pets/{id}']).toMatchObject({ action: 'update', updated: ['headers'] });
    const gp = read(file('get-pet.json'));
    expect(gp.headers).toEqual([{ name: 'X-Trace', value: 't1' }]);
    expect(gp).toMatchObject({ docs: 'my notes', name: 'Fetch one pet', expect: { status: 200 }, mock: { status: 200, body: '{"id":1}' } });
    expect(byOp['GET /owners'].action).toBe('add');
    expect(fs.existsSync(byOp['GET /owners'].file)).toBe(true);
    expect(path.relative(col, byOp['GET /owners'].file)).toBe(path.join('owners', 'listowners.json'));

    // second sync: the conflict is still reported (base kept), everything else unchanged
    const again = syncOpenApi(result, col, root, { apply: true });
    expect(again.items.filter((i) => i.action !== 'unchanged').map((i) => [i.op, i.action])).toEqual([['GET /pets', 'conflict']]);
    // user resolves by matching the spec: conflict goes away
    edit(file('list-pets.json'), (r) => (r.params[0].value = '20'));
    expect(syncOpenApi(result, col, root, { apply: true }).items.every((i) => i.action === 'unchanged')).toBe(true);
  });

  it('reports removed operations without deleting; follows a renamed path by operationId; leaves untracked files', async () => {
    const { root, col, file } = await setup();
    fs.writeFileSync(path.join(col, 'hand-made.json'), serializeRequest({ ...read(file('list-pets.json')), origin: undefined, name: 'Hand made' }));
    const next = JSON.parse(spec());
    delete next.paths['/pets'].post;
    next.paths['/animals/{id}'] = next.paths['/pets/{id}'];
    delete next.paths['/pets/{id}'];
    const plan = syncOpenApi(await importOpenApiText(JSON.stringify(next), 'pets.json'), col, root, { apply: true });
    expect(plan.removed.map((r) => r.op)).toEqual(['POST /pets']);
    expect(fs.existsSync(file('create-pet.json'))).toBe(true);
    const moved = plan.items.find((i) => i.op === 'GET /animals/{id}')!;
    expect(moved).toMatchObject({ action: 'update', file: file('get-pet.json'), updated: ['url'] });
    expect(read(file('get-pet.json')).url).toBe('{{baseUrl}}/animals/{{id}}');
    expect(read(file('get-pet.json')).origin!.op).toBe('GET /animals/{id}');
    expect(plan.untracked).toBe(1);
    const text = formatSyncPlan(plan, true);
    expect(text).toMatch(/1 updated, 0 added, 0 with conflicts, 1 unchanged, 1 no longer in the spec, 1 not from OpenAPI/);
    expect(text).not.toMatch(/—/);
  });

  it('moves literal secrets to .env like import and refuses targets outside the workspace', async () => {
    const { root, col } = await setup();
    const next = JSON.parse(spec());
    next.paths['/pets'].get.parameters.push({ name: 'X-Api-Key', in: 'header', example: 'sk_live_abc123' });
    const plan = syncOpenApi(await importOpenApiText(JSON.stringify(next), 'pets.json'), col, root, { apply: true });
    expect(plan.dotenvKeys.length).toBe(1);
    const all = fs.readdirSync(col, { recursive: true }).map(String).filter((f) => f.endsWith('.json')).map((f) => fs.readFileSync(path.join(col, f), 'utf8')).join('\n');
    expect(all).not.toContain('sk_live_abc123');
    expect(fs.readFileSync(path.join(root, '.env'), 'utf8')).toContain('sk_live_abc123');
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-out-'));
    await expect(async () => syncOpenApi(await importOpenApiText(spec(), 'p.json'), outside, root)).rejects.toThrow();
  });
});
