import { describe, it, expect } from 'vitest';
import { buildSchema } from 'graphql';
import * as B from '../src/webview/gqlBuilder';
import { loadSchemaText, loadSchema, rootFields } from '../src/webview/gqlSchema';
import { introspectionFromSchema } from 'graphql';

const SDL = `type Query { user(id: ID!): User  users(first: Int): [User!]! }
type User { id: ID! name: String posts(limit: Int): [Post!]! }
type Post { id: ID! title: String }
type Subscription { postAdded: Post }`;
const schema = buildSchema(SDL);
const norm = (s: string) => s.replace(/\s+/g, ' ').trim();

describe('GraphQL builder: tree -> text', () => {
  it('checks a nested field, creating the operation and ancestors', () => {
    const r = B.toggleField('', 'query', ['user', 'posts', 'title'], true);
    expect(r.ok && norm(r.text)).toBe('{ user { posts { title } } }');
  });
  it('unchecks a field with its subtree; removes the empty operation', () => {
    let t = (B.toggleField('', 'query', ['user', 'name'], true) as { text: string }).text;
    t = (B.toggleField(t, 'query', ['user', 'id'], true) as { text: string }).text;
    t = (B.toggleField(t, 'query', ['user', 'name'], false) as { text: string }).text;
    expect(norm(t)).toBe('{ user { id } }');
    t = (B.toggleField(t, 'query', ['user'], false) as { text: string }).text;
    expect(t).toBe('');
  });
  it('sets, replaces and removes arguments (literal and $variable)', () => {
    let t = (B.toggleField('', 'query', ['user', 'id'], true) as { text: string }).text;
    t = (B.setArg(t, 'query', ['user'], 'id', '"42"') as { text: string }).text;
    expect(norm(t)).toBe('{ user(id: "42") { id } }');
    t = (B.setArg(t, 'query', ['user'], 'id', '$id') as { text: string }).text;
    expect(norm(t)).toBe('{ user(id: $id) { id } }');
    t = (B.setArg(t, 'query', ['user'], 'id', '') as { text: string }).text;
    expect(norm(t)).toBe('{ user { id } }');
    expect(B.setArg(t, 'query', ['user'], 'id', '{{bad').ok).toBe(false);
  });
  it('keeps fragments, variable definitions, directives and other operations', () => {
    const src = `query Q($id: ID!) @cached { user(id: $id) { ...U } }
fragment U on User { name }
mutation M { x }`;
    const r = B.toggleField(src, 'query', ['user', 'id'], true);
    expect(r.ok).toBe(true);
    const t = norm((r as { text: string }).text);
    expect(t).toContain('query Q($id: ID!) @cached { user(id: $id) { ...U id } }');
    expect(t).toContain('fragment U on User { name }');
    expect(t).toContain('mutation M { x }');
  });
  it('refuses to edit a query that does not parse (text untouched)', () => {
    const r = B.toggleField('{ user { ', 'query', ['user', 'id'], true);
    expect(r.ok).toBe(false);
  });
  it('adds a subscription operation next to a query', () => {
    const r = B.toggleField('{ users { id } }', 'subscription', ['postAdded', 'title'], true);
    expect(norm((r as { text: string }).text)).toBe('{ users { id } } subscription { postAdded { title } }');
  });
});

describe('GraphQL builder: text -> tree', () => {
  it('reads checked paths and args from edited text', () => {
    const s = B.selection('query { user(id: 1) { name posts(limit: 5) { title } } } subscription { postAdded { id } }');
    expect([...s.checked].sort()).toEqual(['query:user', 'query:user.name', 'query:user.posts', 'query:user.posts.title', 'subscription:postAdded', 'subscription:postAdded.id']);
    expect(s.args.get('query:user')).toEqual({ id: '1' });
    expect(s.args.get('query:user.posts')).toEqual({ limit: '5' });
  });
  it('fields inside fragments count as selected, marked read-only with their origin; reports a parse error', () => {
    const s = B.selection('{ user { id ...U ... on User { posts { title } } } } fragment U on User { name id }');
    expect(s.checked.has('query:user.name')).toBe(true);
    expect(s.via.get('query:user.name')).toBe('U');
    expect(s.via.get('query:user.posts.title')).toBe('... on User');
    expect(s.via.has('query:user.id')).toBe(false); // also selected directly: editable
    expect(B.selection('{ user {').ok).toBe(false);
  });
  it('recursive fragment spreads do not loop', () => {
    const s = B.selection('{ user { ...A } } fragment A on User { ...B name } fragment B on User { ...A id }');
    expect(s.ok).toBe(true);
    expect(s.checked.has('query:user.id')).toBe(true);
  });
  it('reports aliases per path', () => {
    const s = B.selection('{ me: user(id: 1) { id } other: user(id: 2) { id } }');
    expect(s.aliases.get('query:user')).toEqual(['me', 'other']);
    expect(s.args.get('query:user')).toEqual({ id: '1' });
  });
  it('round-trips: builder output reads back as the same selection', () => {
    let t = (B.toggleField('', 'query', ['users', 'posts', 'id'], true) as { text: string }).text;
    t = (B.setArg(t, 'query', ['users'], 'first', '10') as { text: string }).text;
    const s = B.selection(t);
    expect(s.checked.has('query:users.posts.id')).toBe(true);
    expect(s.args.get('query:users')).toEqual({ first: '10' });
  });
  it('child field lists for object types', () => {
    expect(B.hasChildren(schema, 'User')).toBe(true);
    expect(B.hasChildren(schema, 'String')).toBe(false);
    expect(B.childFields(schema, 'User').map((f) => f.name)).toEqual(['id', 'name', 'posts']);
    expect(B.childFields(schema, 'User')[2].args).toEqual([{ name: 'limit', type: 'Int' }]);
  });
});

describe('GraphQL local schema files', () => {
  it('parses SDL and builds the builder tree from it', () => {
    const s = loadSchemaText(SDL);
    expect(rootFields(s).map((r) => r.kind)).toEqual(['query', 'subscription']);
    expect(B.childFields(s, 'Query').map((f) => f.name)).toEqual(['user', 'users']);
    expect(loadSchema({ sdl: SDL }).getType('Post')).toBeTruthy();
  });
  it('parses introspection JSON (bare and {data})', () => {
    const j = introspectionFromSchema(schema);
    expect(loadSchemaText(JSON.stringify(j)).getType('User')).toBeTruthy();
    expect(loadSchemaText(JSON.stringify({ data: j })).getType('User')).toBeTruthy();
  });
  it('honest errors for empty, bad SDL and bad JSON', () => {
    expect(() => loadSchemaText('  ')).toThrow(/empty/);
    expect(() => loadSchemaText('type Query {')).toThrow(/SDL/);
    expect(() => loadSchemaText('{ nope')).toThrow(/JSON/);
  });
});

describe('GraphQL builder: keeps the source as written', () => {
  const src = `# Fetch a user
query GetUser {
  # who
  user(id: 1) {
    id # primary key
    name
  }
}
`;
  it('adding a field keeps comments and layout', () => {
    const r = B.toggleField(src, 'query', ['user', 'posts', 'title'], true);
    expect(r.ok && r.text).toBe(`# Fetch a user
query GetUser {
  # who
  user(id: 1) {
    id # primary key
    name
    posts {
      title
    }
  }
}
`);
  });
  it('removing a field removes only its line (with its trailing comment)', () => {
    const r = B.toggleField(src, 'query', ['user', 'id'], false);
    expect(r.ok && r.text).toBe(`# Fetch a user
query GetUser {
  # who
  user(id: 1) {
    name
  }
}
`);
  });
  it('removing the last child removes the empty parent too', () => {
    let t = (B.toggleField(src, 'query', ['user', 'id'], false) as { text: string }).text;
    t = (B.toggleField(t, 'query', ['user', 'name'], false) as { text: string }).text;
    expect(t).toBe('# Fetch a user\n'); // the comment outside the operation stays
    expect(B.selection(t).ok).toBe(true);
    expect((B.toggleField(t, 'query', ['user'], true) as { text: string }).text).toBe('# Fetch a user\n\n{\n  user\n}\n');
    const two = '{ a { b } c }';
    expect((B.toggleField(two, 'query', ['a', 'b'], false) as { text: string }).text).toBe('{ c }');
  });
  it('one-line queries stay one line; leaf fields get a selection set', () => {
    expect((B.toggleField('{ user { id } }', 'query', ['user', 'name'], true) as { text: string }).text).toBe('{ user { id name } }');
    expect((B.toggleField('{ user }', 'query', ['user', 'posts', 'id'], true) as { text: string }).text).toBe('{ user {\n  posts {\n    id\n  }\n} }');
  });
  it('setting an argument rewrites only the field head; comments inside the selection stay', () => {
    const r = B.setArg(src, 'query', ['user'], 'id', '"7"');
    expect(r.ok && r.text).toContain('  user(id: "7") {\n    id # primary key');
    expect(r.ok && r.text.startsWith('# Fetch a user\nquery GetUser {\n  # who\n')).toBe(true);
  });
});

describe('GraphQL builder: auto-declares variables', () => {
  it('declares $var with the argument type on a named, anonymous or shorthand operation', () => {
    const named = B.setArg('query Q { user(id: 1) { id } }', 'query', ['user'], 'id', '$id', 'ID!');
    expect(named.ok && named.text).toBe('query Q($id: ID!) { user(id: $id) { id } }');
    expect(named.ok && named.declared).toBe('id');
    const kw = B.setArg('query { user { id } }', 'query', ['user'], 'id', '$id', 'ID!');
    expect(kw.ok && kw.text).toBe('query($id: ID!) { user(id: $id) { id } }');
    const short = B.setArg('{ user { id } }', 'query', ['user'], 'id', '$id', 'ID!');
    expect(short.ok && short.text).toBe('query($id: ID!) { user(id: $id) { id } }');
    expect(B.selection(short.ok ? short.text : '').ok).toBe(true);
  });
  it('appends to existing declarations and never declares twice', () => {
    const r = B.setArg('query Q($n: Int) { users(first: $n) { id posts { id } } }', 'query', ['users', 'posts'], 'limit', '$lim', 'Int');
    expect(r.ok && r.text).toBe('query Q($n: Int, $lim: Int) { users(first: $n) { id posts(limit: $lim) { id } } }');
    const again = B.setArg(r.ok ? r.text : '', 'query', ['users'], 'first', '$lim', 'Int');
    expect(again.ok && again.text).toBe('query Q($n: Int, $lim: Int) { users(first: $lim) { id posts(limit: $lim) { id } } }');
    expect(again.ok && again.declared).toBeUndefined();
  });
  it('literals and variables nested in objects are not declared', () => {
    const r = B.setArg('{ user { id } }', 'query', ['user'], 'id', '"1"', 'ID!');
    expect(r.ok && r.text).toBe('{ user(id: "1") { id } }');
  });
  it('works for a mutation', () => {
    const r = B.setArg('mutation { x }', 'mutation', ['x'], 'v', '$v', 'String');
    expect(r.ok && r.text).toBe('mutation($v: String) { x(v: $v) }');
  });
});

describe('GraphQL schema file path is saved with the request', () => {
  it('round-trips body.schemaFile for graphql and drops it for other bodies', async () => {
    const { normalizeRequest, serializeRequest, parseRequest } = await import('../src/model/schema');
    const base = { kind: 'request', version: 1, name: 'g', method: 'POST', url: 'http://x/graphql', headers: [], params: [] };
    const g = normalizeRequest({ ...base, body: { type: 'graphql', content: '{ a }', schemaFile: 'schemas/api.graphql' } });
    expect(g.body.schemaFile).toBe('schemas/api.graphql');
    expect(parseRequest(serializeRequest(g)).body.schemaFile).toBe('schemas/api.graphql');
    const j = normalizeRequest({ ...base, body: { type: 'json', content: '{}', schemaFile: 'x.graphql' } });
    expect(j.body.schemaFile).toBeUndefined();
  });
});
