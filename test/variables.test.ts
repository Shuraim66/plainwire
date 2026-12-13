import { describe, expect, it } from 'vitest';
import { listVariables, looksSecret, parseDotenv, serializeDotenv, substitute } from '../src/model/variables';
import { parseEnvironments, resolveVarMaps, serializeEnvironments } from '../src/model/environments';
import { buildRequest } from '../src/http/build';
import { newRequest } from '../src/model/schema';

describe('substitute', () => {
  it('replaces known vars, reports missing, tolerates spaces', () => {
    const r = substitute('{{a}}/{{ b }}/{{c}}/{{c}}', { a: '1' }, { b: '2', a: 'no' });
    expect(r.text).toBe('1/2/{{c}}/{{c}}');
    expect(r.missing).toEqual(['c']);
  });
  it('is single pass (no recursive expansion)', () => {
    expect(substitute('{{a}}', { a: '{{a}}' }).text).toBe('{{a}}');
  });
  it('lists variables', () => {
    expect(listVariables('{{x}} {{y.z}} {{x}}')).toEqual(['x', 'y.z']);
  });
});

describe('dotenv', () => {
  it('parses common syntax', () => {
    const v = parseDotenv([
      '# comment', 'A=1', 'export B=two', 'C="quoted # not comment\\nnext"', "D='single'", 'E=val # inline', 'bad line', 'F=', '',
    ].join('\n'));
    expect(v).toEqual({ A: '1', B: 'two', C: 'quoted # not comment\nnext', D: 'single', E: 'val', F: '' });
  });
  it('serialize -> parse round trip', () => {
    const vars = { A: 'plain', B: 'has space', C: 'quote"inside', D: '' };
    expect(parseDotenv(serializeDotenv(vars, 'hdr'))).toEqual(vars);
  });
  it('secret heuristic', () => {
    expect(looksSecret('apiToken')).toBe(true);
    expect(looksSecret('CLIENT_SECRET')).toBe(true);
    expect(looksSecret('baseUrl')).toBe(false);
  });
});

describe('environments', () => {
  it('parse/serialize and precedence', () => {
    const f = parseEnvironments(serializeEnvironments({ kind: 'environments', version: 1, environments: { dev: { base: 'env', n: '1' } } }));
    const maps = resolveVarMaps({ envFile: f, active: 'dev', dotenv: { base: 'dotenv', only: 'd' }, dotenvActive: { n: 'active' } });
    expect(substitute('{{base}} {{n}} {{only}}', ...maps).text).toBe('env active d');
  });
  it('rejects wrong kind', () => {
    expect(() => parseEnvironments('{"kind":"x"}')).toThrow();
  });
});

describe('buildRequest', () => {
  it('substitutes url/params/headers/body and adds auth + content-type', () => {
    const r = newRequest('x', 'POST', '{{base}}/items?x=1');
    r.params = [{ name: 'q', value: '{{q}}' }, { name: 'off', value: '1', enabled: false }];
    r.headers = [{ name: 'X-Id', value: '{{id}}' }];
    r.body = { type: 'json', content: '{"q":"{{q}}"}' };
    r.auth = { type: 'bearer', token: '{{TOKEN}}' };
    const b = buildRequest(r, [{ base: 'https://h', q: 'a b', id: '7', TOKEN: 't' }]);
    expect(b.url).toBe('https://h/items?x=1&q=a%20b');
    expect(b.headers).toContainEqual(['X-Id', '7']);
    expect(b.headers).toContainEqual(['Authorization', 'Bearer t']);
    expect(b.headers).toContainEqual(['Content-Type', 'application/json']);
    expect(b.body).toBe('{"q":"a b"}');
    expect(b.missingVars).toEqual([]);
  });
  it('basic auth, missing vars, default scheme, GET has no body', () => {
    const r = newRequest('x', 'GET', 'example.com/{{p}}');
    r.auth = { type: 'basic', username: 'u', password: 'p' };
    r.body = { type: 'text', content: 'ignored' };
    const b = buildRequest(r, []);
    expect(b.url).toBe('http://example.com/{{p}}');
    expect(b.missingVars).toEqual(['p']);
    expect(b.headers).toContainEqual(['Authorization', 'Basic ' + Buffer.from('u:p').toString('base64')]);
    expect(b.body).toBeUndefined();
  });
  it('explicit Authorization header wins over auth tab; form bodies', () => {
    const r = newRequest('x', 'POST', 'http://a');
    r.headers = [{ name: 'authorization', value: 'Custom z' }];
    r.auth = { type: 'bearer', token: 't' };
    r.body = { type: 'form-urlencoded', form: [{ name: 'a', value: '{{v}}' }, { name: 'b', value: '2', enabled: false }] };
    const b = buildRequest(r, [{ v: '1' }]);
    expect(b.headers.filter(([k]) => k.toLowerCase() === 'authorization')).toEqual([['authorization', 'Custom z']]);
    expect(String(b.body)).toBe('a=1');
  });
  it('graphql body', () => {
    const r = newRequest('x', 'POST', 'http://a');
    r.body = { type: 'graphql', content: 'query { a }', variables: '{"n": {{n}}}' };
    expect(JSON.parse(buildRequest(r, [{ n: '3' }]).body as string)).toEqual({ query: 'query { a }', variables: { n: 3 } });
  });
});
