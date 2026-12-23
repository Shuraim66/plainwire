import { describe, expect, it } from 'vitest';
import { newRequest, parseRequest, serializeRequest } from '../src/model/schema';
import { evaluateExpect } from '../src/assert/evaluate';

// Every GUI Tests row type round-trips through the request file and runs on the shared engine.
describe('scriptless GUI tests', () => {
  it('all row types save to JSON, load back, and report pass/fail per row', () => {
    const r = newRequest('t', 'GET', 'http://h/x');
    r.expect = { status: 200, maxTimeMs: 100, assertions: [
      { source: 'header', name: 'x-id', op: 'exists' },
      { source: 'header', name: 'content-type', op: 'equals', value: 'application/json' },
      { source: 'json', path: '$.user.id', op: 'exists' },
      { source: 'json', path: '$.user.id', op: 'equals', value: 7 },
      { source: 'json', path: '$.tags', op: 'contains', value: 'a' },
      { source: 'body', op: 'contains', value: 'nope' },
    ] };
    const text = serializeRequest(r);
    expect(JSON.parse(text).expect.assertions).toHaveLength(6);
    const back = parseRequest(text);
    expect(back.expect).toEqual(r.expect);
    const res = evaluateExpect(back.expect, { status: 200, timeMs: 20, headers: [['x-id', '1'], ['content-type', 'application/json']], bodyText: '{"user":{"id":7},"tags":["a"]}' }, []);
    expect(res.statusPassed).toBe(true);
    expect(res.checks.map((c) => c.passed)).toEqual([true, true, true, true, true, false, true]);
    expect(res.passed).toBe(false);
  });
});
