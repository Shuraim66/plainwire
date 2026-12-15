import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildRequest } from '../src/http/build';
import { normalizeRequest, serializeRequest } from '../src/model/schema';
import { pathVariables } from '../src/model/variables';

const golden = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'parity', 'pathparams.json'), 'utf8')) as {
  cases: { name: string; request: unknown; vars: Record<string, string>; url: string; missing: string[] }[];
};

describe('path params (parity with the Go CLI: pathparams.json)', () => {
  it.each(golden.cases.map((c) => [c.name, c] as const))('%s', (_n, c) => {
    const b = buildRequest(normalizeRequest(c.request), [c.vars]);
    expect(b.url).toBe(c.url);
    expect([...b.missingVars].sort()).toEqual(c.missing);
  });
  it('round-trips through the request file; empty list is omitted', () => {
    const r = normalizeRequest(golden.cases[0].request);
    expect(JSON.parse(serializeRequest(r)).pathParams).toEqual([{ name: 'id', value: '42' }, { name: 'postId', value: '7' }]);
    r.pathParams = [];
    expect(JSON.parse(serializeRequest(r)).pathParams).toBeUndefined();
  });
  it('pathVariables lists {{names}} before ? and #', () => {
    expect(pathVariables('{{baseUrl}}/u/{{id}}/{{id}}?x={{q}}#{{h}}')).toEqual(['id']);
    expect(pathVariables('http://{{host}}:8080/a/{{token}}')).toEqual(['token']);
    expect(pathVariables('/a/{{x}}')).toEqual(['x']);
    expect(pathVariables('{{baseUrl}}/orders/{{$uuid}}/{{id}}')).toEqual(['id']);
  });
});
