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
  it('does not count fields inside fragments; reports a parse error', () => {
    const s = B.selection('{ user { ...U } } fragment U on User { name }');
    expect(s.checked.has('query:user.name')).toBe(false);
    expect(B.selection('{ user {').ok).toBe(false);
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
