import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ui = vi.hoisted(() => ({
  input: [] as (string | undefined)[],
  info: [] as (string | undefined)[],
  validate: undefined as undefined | ((v: string) => string | undefined),
  messages: [] as string[],
}));

vi.mock('vscode', () => {
  class EventEmitter<T> {
    private l: ((e: T) => void)[] = [];
    event = (f: (e: T) => void) => (this.l.push(f), { dispose() {} });
    fire(e: T) { for (const f of this.l) f(e); }
    dispose() {}
  }
  return {
    EventEmitter,
    StatusBarAlignment: { Left: 1 },
    window: {
      createStatusBarItem: () => ({ show() {}, dispose() {}, text: '' }),
      showInputBox: async (o: { validateInput?: (v: string) => string | undefined }) => { ui.validate = o.validateInput; return ui.input.shift(); },
      showQuickPick: async () => undefined,
      showInformationMessage: async (m: string) => (ui.messages.push(m), ui.info.shift()),
      showWarningMessage: async (m: string) => (ui.messages.push(m), undefined),
      showErrorMessage: async (m: string) => (ui.messages.push(m), undefined),
      setStatusBarMessage: () => ({ dispose() {} }),
    },
  };
});

import { checkEnvRename, renameEnvironment as renameInFile } from '../src/model/envEdit';
import { emptyEnvironments, parseEnvironments } from '../src/model/environments';
import { EnvManager } from '../src/ui/env';
import { renameEnvironment } from '../src/ui/envView';

function fileWith(...names: string[]) {
  const f = emptyEnvironments();
  names.forEach((n, i) => (f.environments[n] = { baseUrl: `http://h${i}`, n: String(i) }));
  return f;
}

describe('renameEnvironment (pure)', () => {
  it('keeps order and variables, does not mutate the input', () => {
    const f = fileWith('dev', 'staging', 'prod');
    const out = renameInFile(f, 'staging', 'qa');
    expect(Object.keys(out.environments)).toEqual(['dev', 'qa', 'prod']);
    expect(out.environments.qa).toEqual({ baseUrl: 'http://h1', n: '1' });
    expect(Object.keys(f.environments)).toEqual(['dev', 'staging', 'prod']);
  });
  it('validates empty, duplicate, reserved, missing; same name is not an error', () => {
    const f = fileWith('dev', 'prod');
    expect(checkEnvRename('  ', 'dev', f)).toMatch(/required/);
    expect(checkEnvRename('prod', 'dev', f)).toMatch(/exists/);
    expect(checkEnvRename('__proto__', 'dev', f)).toMatch(/reserved/);
    expect(checkEnvRename('x', 'gone', f)).toMatch(/no longer exists/);
    expect(checkEnvRename('dev', 'dev', f)).toBeUndefined();
    expect(() => renameInFile(f, 'dev', 'prod')).toThrow(/exists/);
    expect(renameInFile(f, 'dev', ' local ').environments.local).toBeDefined();
  });
});

describe('Rename Environment command', () => {
  let root: string;
  let env: EnvManager;
  let state: Record<string, unknown>;
  const envJson = () => parseEnvironments(fs.readFileSync(path.join(root, 'api', 'environments.json'), 'utf8'));

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'pw-envrename-'));
    fs.mkdirSync(path.join(root, 'api'));
    state = {};
    const ctx = { workspaceState: { get: (k: string) => state[k], update: async (k: string, v: unknown) => void (state[k] = v) } };
    env = new EnvManager(ctx as never, () => ({ root, apiDir: path.join(root, 'api') }));
    env.writeEnvFile(fileWith('dev', 'staging', 'prod'));
    ui.input = []; ui.info = []; ui.messages = [];
  });

  it('renames the key in place, active follows, editors are notified, .env file renamed on accept', async () => {
    await env.setActive('staging');
    env.capturedMap().token = 'abc';
    fs.writeFileSync(path.join(root, '.env.staging'), 'SECRET=1\n');
    let fired = 0;
    env.onDidChange(() => fired++);
    ui.input = ['qa'];
    ui.info = ['Rename to .env.qa'];
    expect(await renameEnvironment(env, { kind: 'env', name: 'staging' })).toBe('qa');
    expect(Object.keys(envJson().environments)).toEqual(['dev', 'qa', 'prod']);
    expect(envJson().environments.qa).toEqual({ baseUrl: 'http://h1', n: '1' });
    expect(env.active).toBe('qa');
    expect(fired).toBeGreaterThan(0);
    expect(env.capturedMap().token).toBe('abc');
    expect(fs.existsSync(path.join(root, '.env.staging'))).toBe(false);
    expect(fs.readFileSync(path.join(root, '.env.qa'), 'utf8')).toBe('SECRET=1\n');
    expect(env.varMaps().some((m) => m.SECRET === '1')).toBe(true);
  });

  it('keeps the .env file when declined; inactive env leaves active alone', async () => {
    await env.setActive('dev');
    fs.writeFileSync(path.join(root, '.env.prod'), 'S=1\n');
    ui.input = ['live'];
    ui.info = ['Keep'];
    await renameEnvironment(env, { kind: 'env', name: 'prod' });
    expect(env.active).toBe('dev');
    expect(fs.existsSync(path.join(root, '.env.prod'))).toBe(true);
    expect(fs.existsSync(path.join(root, '.env.live'))).toBe(false);
  });

  it('never overwrites an existing target .env file', async () => {
    fs.writeFileSync(path.join(root, '.env.prod'), 'OLD=1\n');
    fs.writeFileSync(path.join(root, '.env.live'), 'NEW=1\n');
    ui.input = ['live'];
    await renameEnvironment(env, { kind: 'env', name: 'prod' });
    expect(fs.readFileSync(path.join(root, '.env.live'), 'utf8')).toBe('NEW=1\n');
    expect(fs.existsSync(path.join(root, '.env.prod'))).toBe(true);
    expect(ui.messages.join('\n')).toMatch(/already exists/);
  });

  it('validator refuses duplicate/empty; cancel or same name writes nothing', async () => {
    const before = fs.readFileSync(path.join(root, 'api', 'environments.json'), 'utf8');
    ui.input = [undefined];
    expect(await renameEnvironment(env, { kind: 'env', name: 'dev' })).toBeUndefined();
    expect(ui.validate!('prod')).toMatch(/exists/);
    expect(ui.validate!('')).toMatch(/required/);
    ui.input = ['dev'];
    expect(await renameEnvironment(env, { kind: 'env', name: 'dev' })).toBeUndefined();
    expect(fs.readFileSync(path.join(root, 'api', 'environments.json'), 'utf8')).toBe(before);
  });

  it('refuses when environments.json cannot be parsed', async () => {
    fs.writeFileSync(path.join(root, 'api', 'environments.json'), '{ broken');
    ui.input = ['x'];
    expect(await renameEnvironment(env, { kind: 'env', name: 'dev' })).toBeUndefined();
    expect(fs.readFileSync(path.join(root, 'api', 'environments.json'), 'utf8')).toBe('{ broken');
  });
});
