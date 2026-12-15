import { describe, it, expect, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { buildSchema, graphqlSync, getIntrospectionQuery } from 'graphql';
import { loadSchema, rootFields, typeInfo, schemaStats, searchSchema, fieldSnippet, validateQuery } from '../src/webview/gqlSchema';
import { introspectionRequest, parseIntrospectionResponse, SchemaCache, INTROSPECTION_QUERY } from '../src/graphql/introspect';
import { executeRequest, errorResponse } from '../src/auth/execute';
import { sendRequest } from '../src/http/send';
import { TokenCache } from '../src/auth/oauth2';
import { Redactor } from '../src/security/redact';
import { newRequest } from '../src/model/schema';

const SDL = `
  "A pet"
  type Pet implements Node { id: ID! name: String! kind: Kind tags(first: Int = 5): [String!] owner: Person secretNote: String @deprecated(reason: "use notes") }
  interface Node { id: ID! }
  type Person implements Node { id: ID! email: String }
  union SearchHit = Pet | Person
  enum Kind { DOG CAT @deprecated(reason: "no cats") }
  input PetInput { name: String! kind: Kind = DOG }
  type Query { pet(id: ID!): Pet pets(limit: Int): [Pet!]! search(q: String!): [SearchHit!]! version: String }
  type Mutation { addPet(input: PetInput!): Pet }
`;
const schemaSrc = buildSchema(SDL);
const intro = graphqlSync({ schema: schemaSrc, source: getIntrospectionQuery({ descriptions: true, inputValueDeprecation: true }) }).data;

describe('schema helpers (webview explorer)', () => {
  const s = loadSchema({ data: intro });
  it('loads { data: { __schema } } and { __schema }; rejects other JSON', () => {
    expect(loadSchema(intro).getQueryType()?.name).toBe('Query');
    expect(() => loadSchema({ data: { hello: 1 } })).toThrow(/no __schema/);
    expect(() => loadSchema(null)).toThrow();
  });
  it('root fields, type details, stats, search', () => {
    const roots = rootFields(s);
    expect(roots.map((r) => [r.kind, r.typeName, r.fields.length])).toEqual([['query', 'Query', 4], ['mutation', 'Mutation', 1]]);
    expect(roots[0].fields[0]).toEqual({ name: 'pet', type: 'Pet', typeName: 'Pet', args: [{ name: 'id', type: 'ID!', required: true }] });
    const pet = typeInfo(s, 'Pet')!;
    expect(pet).toMatchObject({ kind: 'object', description: 'A pet', interfaces: ['Node'] });
    expect(pet.fields!.find((f) => f.name === 'tags')!.args[0]).toEqual({ name: 'first', type: 'Int', required: false, defaultValue: '5' });
    expect(pet.fields!.find((f) => f.name === 'secretNote')!.deprecated).toBe('use notes');
    expect(typeInfo(s, 'SearchHit')).toMatchObject({ kind: 'union', possibleTypes: ['Pet', 'Person'] });
    expect(typeInfo(s, 'Node')!.possibleTypes!.sort()).toEqual(['Person', 'Pet']);
    expect(typeInfo(s, 'Kind')!.enumValues).toEqual([{ name: 'DOG' }, { name: 'CAT', deprecated: 'no cats' }]);
    expect(typeInfo(s, 'PetInput')!.inputFields).toEqual([{ name: 'name', type: 'String!', required: true }, { name: 'kind', type: 'Kind', required: false, defaultValue: '"DOG"' }]);
    expect(typeInfo(s, 'Nope')).toBeUndefined();
    expect(schemaStats(s)).toEqual({ types: 12, queries: 4, mutations: 1, subscriptions: 0 });
    expect(searchSchema(s, 'PET').map((x) => `${x.kind}:${x.label}`)).toEqual(['field:pet', 'field:pets', 'field:addPet', 'type:Pet', 'type:PetInput']);
  });
  it('field snippets: whole operation with variables when empty, field with selection otherwise', () => {
    expect(fieldSnippet(s, 'query', 'pet', true)).toBe('query Pet($id: ID!) {\n  pet(id: $id) {\n    id\n    name\n    kind\n    tags\n    secretNote\n  }\n}\n');
    expect(fieldSnippet(s, 'query', 'version', false)).toBe('version');
    expect(fieldSnippet(s, 'query', 'search', false)).toBe('search(q: $q) {\n  __typename\n}');
    expect(fieldSnippet(s, 'mutation', 'addPet', true)).toMatch(/^mutation AddPet\(\$input: PetInput!\) \{\n {2}addPet\(input: \$input\)/);
    const generated = fieldSnippet(s, 'query', 'pet', true);
    expect(validateQuery(s, generated)).toEqual([]);
  });
  it('validation reports schema errors with positions and tolerates {{vars}}', () => {
    expect(validateQuery(s, '{ pet(id: "1") { nmae } }')).toEqual([{ message: 'Cannot query field "nmae" on type "Pet". Did you mean "name"?', line: 1, column: 18 }]);
    expect(validateQuery(s, '{ pet(id: {{petId}}) { name } }')).toEqual([]);
    expect(validateQuery(s, '{ pet(id: ')[0].message).toMatch(/Syntax Error/);
    expect(validateQuery(s, '   ')).toEqual([]);
  });
});

describe('introspection fetch (extension side)', () => {
  const servers: http.Server[] = [];
  afterAll(() => servers.forEach((x) => x.close()));
  const ok = (body: string, extra: Partial<ReturnType<typeof errorResponse>> = {}) => ({ ...errorResponse(''), error: undefined, ok: true, status: 200, statusText: 'OK', body, ...extra });

  it('introspection request keeps URL, headers, auth and settings; drops expect/capture', () => {
    const r = newRequest('q', 'GET', 'https://api.test/graphql');
    r.headers = [{ name: 'X-Api-Key', value: '{{KEY}}' }];
    r.auth = { type: 'bearer', token: '{{T}}' };
    r.settings = { timeoutMs: 1000 };
    r.expect = { status: 200 };
    r.capture = [{ name: 'x', source: 'status' } as never];
    const i = introspectionRequest(r);
    expect(i).toMatchObject({ method: 'POST', url: r.url, headers: r.headers, auth: r.auth, settings: r.settings, body: { type: 'graphql', content: INTROSPECTION_QUERY } });
    expect(i.expect).toBeUndefined();
    expect(i.capture).toBeUndefined();
    expect(r.expect).toEqual({ status: 200 });
  });

  it('parses success, GraphQL errors, non-JSON, truncation and transport errors', () => {
    expect(parseIntrospectionResponse(ok(JSON.stringify({ data: intro })))).toMatchObject({ ok: true });
    expect(parseIntrospectionResponse(ok(JSON.stringify({ errors: [{ message: 'introspection is disabled' }] })))).toEqual({ ok: false, error: 'Schema fetch failed (HTTP 200): introspection is disabled. Introspection may be disabled on this server.' });
    expect(parseIntrospectionResponse(ok('<html>'))).toMatchObject({ ok: false, error: expect.stringMatching(/not JSON/) });
    expect(parseIntrospectionResponse(ok('{}', { truncated: true }))).toMatchObject({ ok: false, error: expect.stringMatching(/larger than 5 MB/) });
    expect(parseIntrospectionResponse(errorResponse('Connection refused'))).toMatchObject({ ok: false, error: 'Schema fetch failed: Connection refused' });
    expect(parseIntrospectionResponse(ok('{"data":{"x":1}}'))).toMatchObject({ ok: false, error: expect.stringMatching(/no __schema/) });
  });

  it('end to end against a local GraphQL server with bearer auth; secrets masked; loads in the explorer', async () => {
    let auth: string | undefined;
    const srv = http.createServer((req, res) => {
      auth = req.headers.authorization;
      const chunks: Buffer[] = [];
      req.on('data', (c) => chunks.push(c)).on('end', () => {
        const { query } = JSON.parse(Buffer.concat(chunks).toString());
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify(graphqlSync({ schema: schemaSrc, source: query })));
      });
    });
    servers.push(srv);
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
    const r = newRequest('q', 'POST', `http://127.0.0.1:${(srv.address() as AddressInfo).port}/graphql`);
    r.body = { type: 'graphql', content: '{ version }' };
    r.auth = { type: 'bearer', token: '{{T}}' };
    const x = await executeRequest(introspectionRequest(r), [{ T: 'tok-SECRET-1' }], sendRequest, { cache: new TokenCache(), redactor: new Redactor() });
    expect(auth).toBe('Bearer tok-SECRET-1');
    const p = parseIntrospectionResponse(x.response);
    expect(p.ok).toBe(true);
    if (p.ok) expect(rootFields(loadSchema(p.data))[0].fields.map((f) => f.name)).toEqual(['pet', 'pets', 'search', 'version']);
    expect(JSON.stringify(x)).not.toContain('tok-SECRET-1');
  });

  it('schema cache is bounded and keyed by URL', () => {
    const c = new SchemaCache(2);
    c.set('a', 1, 't'); c.set('b', 2, 't'); c.set('c', 3, 't');
    expect(c.get('a')).toBeUndefined();
    expect(c.get('c')).toEqual({ data: 3, fetchedAt: 't' });
  });
});
