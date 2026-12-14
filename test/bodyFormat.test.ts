import { describe, expect, it } from 'vitest';
import { contentTypeFor, formatJson, formatXml, languageFor, maskVars, validateJson, validateXml } from '../src/model/bodyFormat';
import { buildRequest } from '../src/http/build';
import type { ApiRequest } from '../src/model/schema';

describe('body mode -> content-type', () => {
  it('maps every mode', () => {
    expect(contentTypeFor('json')).toBe('application/json');
    expect(contentTypeFor('graphql')).toBe('application/json');
    expect(contentTypeFor('text')).toBe('text/plain');
    expect(contentTypeFor('xml')).toBe('application/xml');
    expect(contentTypeFor('form-urlencoded')).toMatch(/^application\/x-www-form-urlencoded/);
    expect(contentTypeFor('form-data')).toMatch(/^multipart\/form-data/);
    expect(contentTypeFor('none')).toBeUndefined();
  });
  it('matches what buildRequest actually sends', () => {
    for (const type of ['json', 'text', 'xml', 'graphql'] as const) {
      const req = { name: 'x', method: 'POST', url: 'https://a.test', params: [], headers: [], body: { type, content: '{}' }, auth: { type: 'none' } } as unknown as ApiRequest;
      const built = buildRequest(req, []);
      const ct = built.headers.find(([k]) => k.toLowerCase() === 'content-type');
      expect(ct?.[1]).toBe(contentTypeFor(type));
    }
  });
  it('language per mode', () => {
    expect(languageFor('json')).toBe('json');
    expect(languageFor('xml')).toBe('xml');
    expect(languageFor('text')).toBe('text');
    expect(languageFor('graphql')).toBe('graphql');
  });
});

describe('validateJson', () => {
  it('accepts valid and empty', () => {
    expect(validateJson('{"a":1,"b":[true,null]}')).toBeUndefined();
    expect(validateJson('   ')).toBeUndefined();
  });
  it('accepts unquoted and quoted variables', () => {
    expect(validateJson('{"id": {{userId}}, "name": "{{name}}"}')).toBeUndefined();
  });
  it('reports line and column of the problem', () => {
    const p = validateJson('{\n  "a": 1,\n  "b": ,\n}');
    expect(p).toBeDefined();
    expect(p!.line).toBe(3);
    expect(p!.column).toBe(8);
    expect(p!.message).toMatch(/expected a value/);
  });
  it('flags truncated JSON at the end', () => {
    const p = validateJson('{"a": [1, 2');
    expect(p).toBeDefined();
    expect(p!.line).toBe(1);
  });
  it('maskVars keeps length', () => {
    const s = 'x {{ a.b }} y';
    expect(maskVars(s).length).toBe(s.length);
  });
});

describe('format', () => {
  it('formats JSON with 2 spaces', () => {
    expect(formatJson('{"a":[1,2],"b":{"c":"d"}}')).toBe('{\n  "a": [\n    1,\n    2\n  ],\n  "b": {\n    "c": "d"\n  }\n}');
  });
  it('throws on invalid JSON', () => {
    expect(() => formatJson('{a:1}')).toThrow();
  });
  it('formats XML', () => {
    expect(formatXml('<?xml version="1.0"?><a><b x="1">t</b><c/><d><e>1</e></d></a>')).toBe(
      '<?xml version="1.0"?>\n<a>\n  <b x="1">t</b>\n  <c/>\n  <d>\n    <e>1</e>\n  </d>\n</a>');
  });
  it('validates XML tag balance', () => {
    expect(validateXml('<a><b/></a>')).toBeUndefined();
    expect(validateXml('<a><b></a>')?.message).toMatch(/does not match/);
    expect(validateXml('<a>\n<b>')?.line).toBe(2);
  });
});

describe('validateJson agrees with JSON.parse', () => {
  const cases = ['{}', '[]', '1', '"x"', '{"a":"b\\n"}', '{"a":1,}', '[1,]', "{'a':1}", '{"a" 1}', 'tru', '01', '"\t"', '{"a":"\\x"}', '[1 2]', '{"a":1}}', '-', '1e5', '[{"a":[null,false,-0.5e-3]}]'];
  for (const c of cases) {
    it(JSON.stringify(c), () => {
      let ok = true;
      try { JSON.parse(c); } catch { ok = false; }
      expect(validateJson(c) === undefined).toBe(ok);
    });
  }
});
