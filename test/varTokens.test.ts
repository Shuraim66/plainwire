import { describe, expect, it } from 'vitest';
import { describeVars, MASK, tokenize, unresolvedLine, unresolvedVars } from '../src/model/varTokens';

describe('tokenize', () => {
  it('splits literals and vars and round-trips', () => {
    const s = '{{base}}/users/{{ id }}?q=1';
    const t = tokenize(s);
    expect(t.map((x) => x.text).join('')).toBe(s);
    expect(t.filter((x) => x.kind === 'var').map((x) => (x.kind === 'var' ? x.name : ''))).toEqual(['base', 'id']);
  });
  it('handles no vars, empty and malformed braces', () => {
    expect(tokenize('')).toEqual([]);
    expect(tokenize('http://x/{y}')).toEqual([{ kind: 'text', text: 'http://x/{y}' }]);
    expect(tokenize('{{bad name}}').every((x) => x.kind === 'text')).toBe(true);
  });
});

describe('unresolvedVars / unresolvedLine', () => {
  it('detects unresolved across texts in order, deduped, any map wins', () => {
    expect(unresolvedVars(['{{a}}/{{b}}', '{{c}} {{a}}'], { b: '1' }, { c: '' })).toEqual(['a']);
    expect(unresolvedVars(['{{x}}{{y}}{{x}}'])).toEqual(['x', 'y']);
  });
  it('ignores prototype keys', () => {
    expect(unresolvedVars(['{{constructor}}'], {})).toEqual(['constructor']);
  });
  it('formats the meta line', () => {
    expect(unresolvedLine([])).toBe('');
    expect(unresolvedLine(['teamId'])).toBe('1 unresolved variable: teamId');
    expect(unresolvedLine(['a', 'b'])).toBe('2 unresolved variables: a, b');
  });
});

describe('describeVars masking', () => {
  it('masks secret-looking names and never leaks their value', () => {
    const info = describeVars(['apiToken', 'host', 'password', 'missingKey'], { apiToken: 'sk-live-123', host: 'example.com', password: 'hunter2' });
    const json = JSON.stringify(info);
    expect(json).not.toContain('sk-live-123');
    expect(json).not.toContain('hunter2');
    expect(info.find((i) => i.name === 'apiToken')).toMatchObject({ resolved: true, preview: MASK, secret: true });
    expect(info.find((i) => i.name === 'host')).toMatchObject({ resolved: true, preview: 'example.com', secret: false });
    expect(info.find((i) => i.name === 'missingKey')).toMatchObject({ resolved: false, preview: '' });
  });
  it('truncates long non-secret previews and dedupes', () => {
    const info = describeVars(['big', 'big'], { big: 'x'.repeat(500) });
    expect(info).toHaveLength(1);
    expect(info[0].preview.length).toBeLessThan(130);
  });
});
