import { describe, it, expect } from 'vitest';
import { convertPmScript } from '../src/importers/pmScript';
import { runScript } from '../src/script/sandbox';

describe('pm.* -> pw.* conversion', () => {
  it('renames supported APIs and the result runs in the sandbox', () => {
    const src = `pm.test("ok", function () { pm.response.to.have.status(200); pm.expect(pm.response.json().id).to.eql(1); });\npm.environment.set("id", pm.response.json().id);`;
    const c = convertPmScript(src);
    expect(c.unsupported).toEqual([]);
    expect(c.code).not.toMatch(/\bpm\./);
    const r = runScript(c.code, { phase: 'post', vars: {}, request: { method: 'GET', url: 'u', headers: [], body: '' }, response: { status: 200, statusText: 'OK', timeMs: 1, headers: [], body: '{"id":1}' } });
    expect(r.ok).toBe(true);
    expect(r.tests).toEqual([{ name: 'ok', passed: true }]);
    expect(r.set).toEqual({ id: '1' });
  });
  it('reports every unsupported API, never silently drops code', () => {
    const src = `const c = require('crypto-js'); pm.sendRequest('http://x', () => {}); postman.setNextRequest('a'); pm.cookies.get('a'); pm.iterationData.get('x'); pm.response.to.be.ok; pm.foo.bar(); setTimeout(() => {}, 1); tests["x"] = true;`;
    const c = convertPmScript(src);
    for (const u of ['require()', 'pm.sendRequest', 'postman.*', 'pm.cookies', 'pm.iterationData', 'pm.response.to...ok', 'pm.foo', 'timers', 'legacy tests[]']) expect(c.unsupported.join('|')).toContain(u);
    expect(c.code).toContain('pw.sendRequest'); // kept, fails honestly at runtime
  });
});
