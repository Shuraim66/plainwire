import { describe, it, expect } from 'vitest';
import { runScript, ScriptInput } from '../src/script/sandbox';

const pre = (vars: Record<string, string> = {}): ScriptInput => ({ phase: 'pre', vars, request: { method: 'GET', url: 'http://x/a', headers: [['Accept', 'application/json']], body: '' } });
const post = (body = '{"id":7,"name":"n","items":[1,2]}', status = 200): ScriptInput => ({
  ...pre({ base: 'http://x' }), phase: 'post',
  response: { status, statusText: 'OK', timeMs: 12, headers: [['Content-Type', 'application/json']], body },
});

describe('script sandbox: API', () => {
  it('variables get/set/unset and request info', () => {
    const r = runScript(`pw.variables.set('a', pw.variables.get('base') + '/x'); pw.environment.set('n', 5); pw.variables.unset('gone'); console.log(pw.request.method, pw.request.headers.get('accept'));`, pre({ base: 'http://h' }));
    expect(r.ok).toBe(true);
    expect(r.set).toEqual({ a: 'http://h/x', n: '5' });
    expect(r.unset).toEqual(['gone']);
    expect(r.logs).toEqual(['GET application/json']);
  });
  it('post: response json/status/headers and tests', () => {
    const r = runScript(`
      pw.test('status', () => pw.response.to.have.status(200));
      pw.test('id', () => pw.expect(pw.response.json().id).to.equal(7));
      pw.test('items', () => pw.expect(pw.response.json().items).to.have.lengthOf(2).and.to.include(2));
      pw.test('prop', () => pw.expect(pw.response.json()).to.have.property('name', 'n'));
      pw.test('hdr', () => pw.expect(pw.response.headers.get('content-type')).to.include('json'));
      pw.test('fails', () => pw.expect(pw.response.code).to.not.equal(200));
      pw.variables.set('id', pw.response.json().id);`, post());
    expect(r.ok).toBe(true);
    expect(r.tests.map((t) => t.passed)).toEqual([true, true, true, true, true, false]);
    expect(r.tests[5].error).toMatch(/expected 200 not to equal 200/);
    expect(r.set.id).toBe('7');
  });
  it('pw.response.status is the number, statusText the phrase, code an alias', () => {
    const r = runScript(`
      pw.test('status num', () => pw.expect(pw.response.status).to.equal(200));
      pw.test('status type', () => pw.expect(pw.response.status).to.be.a('number'));
      pw.test('text', () => pw.expect(pw.response.statusText).to.equal('OK'));
      pw.test('alias', () => pw.expect(pw.response.code).to.equal(pw.response.status));
      pw.test('have.status', () => pw.response.to.have.status(200));
      pw.test('expect().status', () => pw.expect(pw.response).to.have.status(200));`, post());
    expect(r.tests.map((t) => [t.name, t.passed, t.error])).toEqual([
      ['status num', true, undefined], ['status type', true, undefined], ['text', true, undefined], ['alias', true, undefined], ['have.status', true, undefined], ['expect().status', true, undefined]]);
  });
  it('status / header / type-mismatch failures say what they saw', () => {
    const r = runScript(`
      pw.test('s', () => pw.response.to.have.status(201));
      pw.test('not s', () => pw.response.to.not.have.status(500));
      pw.test('str', () => pw.response.to.have.status('200'));
      pw.test('eqstr', () => pw.expect(pw.response.status).to.equal('200'));
      pw.test('old', () => pw.expect(pw.response.status).to.equal('OK'));
      pw.test('h', () => pw.response.to.have.header('X-Missing'));
      pw.test('h ok', () => pw.response.to.have.header('content-type'));`, post('{}', 500));
    const err = Object.fromEntries(r.tests.map((t) => [t.name, t.error ?? 'pass']));
    expect(err.s).toBe('expected response status 500 to be 201');
    expect(err['not s']).toBe('expected response status 500 not to be 500');
    expect(err.str).toBe('expected response status 500 to be "200" (status is a number, e.g. 200)');
    expect(err.eqstr).toBe('expected 500 to equal "200"');
    expect(err.old).toBe('expected 500 to equal "OK"');
    expect(err.h).toBe('expected response to have header "X-Missing"');
    expect(err['h ok']).toBe('pass');
    const t = runScript(`pw.test('t', () => pw.expect(pw.response.status).to.equal('200'));`, post());
    expect(t.tests[0].error).toBe('expected 200 to equal "200" (one is a number and the other a string)');
    expect(JSON.stringify(r.tests)).not.toContain('responseTime'); // no dump of the response object
  });
  it('script error is reported, partial state kept', () => {
    const r = runScript(`pw.variables.set('a','1'); throw new Error('boom');`, pre());
    expect(r.ok).toBe(false);
    expect(r.error).toBe('boom');
    expect(r.set.a).toBe('1');
  });
  it('rejects invalid variable names', () => {
    const r = runScript(`pw.variables.set('__proto__','x')`, pre());
    expect(r.ok).toBe(false);
  });
});

describe('script sandbox: isolation (vm is not a security boundary; these prove no host object leaks)', () => {
  const escapes: [string, string][] = [
    ['require', `require('fs')`],
    ['process', `process.exit(1)`],
    ['globalThis.process', `if (globalThis.process) throw new Error('LEAK'); throw new Error('none')`],
    ['import()', `import('fs')`],
    ['constructor escape via pw', `const P = pw.constructor.constructor('return process')(); P.exit(1)`],
    ['constructor escape via function', `const F = pw.test.constructor; F('return process')()`],
    ['eval', `eval('1+1')`],
    ['new Function', `new Function('return 1')()`],
    ['this.constructor', `(function(){ return this })().constructor.constructor('return process')()`],
    ['error stack host frames', `try { null.x } catch (e) { e.constructor.constructor('return process')() }`],
    ['fetch', `fetch('http://127.0.0.1')`],
    ['setTimeout', `setTimeout(() => {}, 1)`],
    ['WebAssembly', `new WebAssembly.Module(new Uint8Array([0,97,115,109,1,0,0,0]))`],
  ];
  for (const [name, code] of escapes) {
    it(`blocks ${name}`, () => {
      const r = runScript(code, pre());
      expect(r.ok).toBe(false);
      expect(r.error).not.toMatch(/LEAK/);
    });
  }
  it('a floating rejected promise does not fail the script (known: it surfaces as a host unhandledRejection, logged only)', async () => {
    const seen: unknown[] = [];
    const h = (e: unknown) => seen.push(e);
    const old = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection');
    process.on('unhandledRejection', h);
    try {
      const r = runScript(`Promise.reject(new Error('x')); pw.variables.set('a','1')`, pre());
      expect(r.ok).toBe(true);
      await new Promise((res) => setTimeout(res, 20));
    } finally {
      process.removeListener('unhandledRejection', h);
      for (const l of old) process.on('unhandledRejection', l as never);
    }
    expect(seen.length).toBe(1);
  });
  it('no host globals visible', () => {
    const r = runScript(`console.log(typeof require, typeof process, typeof module, typeof Buffer, typeof fetch, typeof setTimeout, typeof __pwInput)`, pre());
    expect(r.logs[0]).toBe('undefined undefined undefined undefined undefined undefined undefined');
  });
  it('poisoning intrinsics cannot forge results', () => {
    const r = runScript(`try { JSON.stringify = () => '{"set":{"x":"1"}}' } catch (e) {} try { Object.prototype.polluted = 1 } catch (e) {}`, pre());
    expect(r.set).toEqual({});
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('timeout stops an infinite loop', () => {
    const t = Date.now();
    const r = runScript(`while (true) {}`, pre(), 200);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/timed out/);
    expect(Date.now() - t).toBeLessThan(3000);
  });
  it('timeout stops a promise-job loop', () => {
    const r = runScript(`const f = () => Promise.resolve().then(f); f();`, pre(), 200);
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/timed out/);
  });
  it('oversized script refused', () => {
    expect(runScript('x'.repeat(100_001), pre()).error).toMatch(/longer/);
  });
});
