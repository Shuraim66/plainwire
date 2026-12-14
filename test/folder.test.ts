import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { hasPlainwireFiles, migrateLegacyFolder, pickFolderSetting, shouldOfferMigration } from '../src/model/folder';

function tmp(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pw-folder-'));
}

describe('requests folder', () => {
  it('defaults to plainwire, honors new then legacy setting', () => {
    expect(pickFolderSetting(undefined, undefined)).toBe('plainwire');
    expect(pickFolderSetting('', '  ')).toBe('plainwire');
    expect(pickFolderSetting(undefined, 'api')).toBe('api');
    expect(pickFolderSetting('reqs', 'api')).toBe('reqs');
  });

  it('detects legacy api/ Plainwire files and migrates non-destructively', () => {
    const root = tmp();
    expect(shouldOfferMigration(root, 'plainwire')).toBe(false);
    fs.mkdirSync(path.join(root, 'api', 'users'), { recursive: true });
    fs.writeFileSync(path.join(root, 'api', 'other.json'), '{"name":"not ours"}');
    expect(hasPlainwireFiles(path.join(root, 'api'))).toBe(false);
    expect(shouldOfferMigration(root, 'plainwire')).toBe(false);
    fs.writeFileSync(path.join(root, 'api', 'users', 'get.json'), '{"kind":"request","method":"GET","url":"x"}');
    expect(shouldOfferMigration(root, 'plainwire')).toBe(true);
    expect(shouldOfferMigration(root, 'api')).toBe(false);
    migrateLegacyFolder(root, 'plainwire');
    expect(fs.existsSync(path.join(root, 'plainwire', 'users', 'get.json'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'plainwire', 'other.json'))).toBe(true);
    expect(fs.existsSync(path.join(root, 'api'))).toBe(false);
    expect(shouldOfferMigration(root, 'plainwire')).toBe(false);
  });

  it('refuses to overwrite an existing target', () => {
    const root = tmp();
    fs.mkdirSync(path.join(root, 'api'));
    fs.mkdirSync(path.join(root, 'plainwire'));
    expect(() => migrateLegacyFolder(root, 'plainwire')).toThrow(/already exists/);
    expect(fs.existsSync(path.join(root, 'api'))).toBe(true);
  });
});
