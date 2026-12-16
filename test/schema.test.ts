import { describe, expect, it } from 'vitest';
import { FormatError, newRequest, parseRequest, serializeRequest, slugify, uniqueName } from '../src/model/schema';

describe('request file format', () => {
  it('round-trips a full request with stable output', () => {
    const r = newRequest('Create user', 'POST', '{{baseUrl}}/users');
    r.params = [{ name: 'a', value: '1' }, { name: 'b', value: '2', enabled: false }];
    r.headers = [{ name: 'Accept', value: 'application/json' }];
    r.body = { type: 'json', content: '{"x":1}' };
    r.auth = { type: 'bearer', token: '{{TOKEN}}' };
    r.expect = { status: 201 };
    r.seq = 10;
    r.docs = 'note';
    const text = serializeRequest(r);
    expect(text.endsWith('\n')).toBe(true);
    const back = parseRequest(text);
    expect(back).toEqual(r);
    expect(serializeRequest(back)).toBe(text);
    // stable key order
    expect(Object.keys(JSON.parse(text))).toEqual(['kind', 'version', 'name', 'method', 'url', 'seq', 'params', 'headers', 'body', 'auth', 'expect', 'docs']);
  });

  it('fills defaults for minimal files', () => {
    const r = parseRequest('{"kind":"request","name":"x","url":"http://a"}');
    expect(r.method).toBe('GET');
    expect(r.params).toEqual([]);
    expect(r.body).toEqual({ type: 'none' });
    expect(r.auth).toEqual({ type: 'none' });
    expect(r.version).toBe(1);
  });

  it('lowercase method is normalized', () => {
    expect(parseRequest('{"kind":"request","method":"post"}').method).toBe('POST');
  });

  it('drops form fields from non-form bodies on serialize', () => {
    const r = newRequest('x');
    r.body = { type: 'json', content: '{}', form: [{ name: 'a', value: 'b' }] };
    expect(JSON.parse(serializeRequest(r)).body).toEqual({ type: 'json', content: '{}' });
  });

  it.each([
    ['not json', '{', /invalid JSON/],
    ['wrong kind', '{"kind":"other"}', /not a request/],
    ['future version', '{"kind":"request","version":99}', /newer/],
    ['bad method', '{"kind":"request","method":"TRACE"}', /unsupported method/],
    ['bad body', '{"kind":"request","body":{"type":"multipart-mixed"}}', /unknown body type/],
    ['bad auth', '{"kind":"request","auth":{"type":"kerberos"}}', /unknown auth type/],
    ['bad headers', '{"kind":"request","headers":{}}', /must be an array/],
  ])('rejects %s', (_n, text, re) => {
    expect(() => parseRequest(text)).toThrow(FormatError);
    expect(() => parseRequest(text)).toThrow(re);
  });

  it('slugify and uniqueName', () => {
    expect(slugify('Get User / By ID!')).toBe('get-user-by-id');
    expect(slugify('Ünïcödé')).toBe('unicode');
    expect(slugify('***')).toBe('untitled');
    const taken = new Set(['a.json']);
    expect(uniqueName('a', taken, '.json')).toBe('a-2.json');
    expect(uniqueName('a', taken, '.json')).toBe('a-3.json');
  });
});
