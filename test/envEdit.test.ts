import { describe, expect, it } from 'vitest';
import { addEnvironment, checkEnvName, checkVarName, deleteEnvVar, gitignoreCovers, removeDotenv, removeEnvironment, setEnvVar, upsertDotenv, variableRows } from '../src/model/envEdit';
import { emptyEnvironments } from '../src/model/environments';
import { parseDotenv } from '../src/model/variables';

describe('environments.json edits', () => {
  it('create, set, delete variable and environment without mutating the input', () => {
    const f0 = emptyEnvironments();
    const f1 = addEnvironment(f0, 'dev', { baseUrl: 'http://localhost' });
    expect(f0.environments).toEqual({});
    const f2 = setEnvVar(f1, 'dev', 'userId', '7');
    expect(f2.environments.dev).toEqual({ baseUrl: 'http://localhost', userId: '7' });
    expect(deleteEnvVar(f2, 'dev', 'userId').environments.dev).toEqual({ baseUrl: 'http://localhost' });
    expect(removeEnvironment(f2, 'dev').environments).toEqual({});
  });
  it('validates names', () => {
    expect(checkVarName('API_TOKEN')).toBeUndefined();
    expect(checkVarName('1x')).toMatch(/letters/);
    expect(checkVarName('__proto__')).toMatch(/reserved/);
    expect(checkEnvName('dev', addEnvironment(emptyEnvironments(), 'dev'))).toMatch(/exists/);
    expect(() => setEnvVar(emptyEnvironments(), 'dev', 'a b', 'x')).toThrow();
  });
});

describe('.env edits (line-preserving)', () => {
  it('replaces in place, keeps comments, appends new', () => {
    const t = '# secrets\nA=1\nexport B=2\n';
    expect(upsertDotenv(t, 'A', 'x')).toBe("# secrets\nA='x'\nexport B=2\n");
    expect(upsertDotenv(t, 'C', 'y z')).toBe("# secrets\nA=1\nexport B=2\nC='y z'\n");
    expect(upsertDotenv('', 'C', 'v')).toBe("C='v'\n");
  });
  it('fills an import hint line "# NAME=" instead of appending', () => {
    expect(upsertDotenv('# from import\n# BEARER_AUTH=\n', 'BEARER_AUTH', 't0k')).toBe("# from import\nBEARER_AUTH='t0k'\n");
  });
  it('keeps CRLF and values with quotes and newlines parse back', () => {
    const out = upsertDotenv('A=1\r\n', 'B', "it's\nmulti");
    expect(out).toMatch(/\r\n$/);
    expect(parseDotenv(out)).toEqual({ A: '1', B: "it's\nmulti" });
  });
  it('removes every assignment of a name', () => {
    expect(removeDotenv('A=1\nB=2\nA=3\n', 'A')).toBe('B=2\n');
  });
});

describe('variable rows in lookup order', () => {
  it('marks shadowed names', () => {
    const rows = variableRows({ baseUrl: 'x', TOKEN: 'plain' }, { TOKEN: 's' }, { baseUrl: 'y' });
    expect(rows).toEqual([
      { name: 'TOKEN', source: 'dotenvActive', shadowed: false },
      { name: 'baseUrl', source: 'environment', shadowed: false },
      { name: 'TOKEN', source: 'environment', shadowed: true },
      { name: 'baseUrl', source: 'dotenv', shadowed: true },
    ]);
  });
});

describe('gitignoreCovers', () => {
  it.each([
    ['.env\n', '.env', true], ['.env\n', '.env.dev', false], ['.env*\n', '.env.dev', true], ['.env.*\n', '.env.dev', true],
    ['/.env\n', '.env', true], ['*.env\n', 'x.env', true], ['.env*\n!.env.example\n', '.env.example', false], [undefined, '.env', false],
  ] as const)('%j covers %s: %s', (gi, f, want) => {
    expect(gitignoreCovers(gi, f)).toBe(want);
  });
});
