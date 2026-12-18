import { describe, expect, it } from 'vitest';
import { pickFolderSetting } from '../src/model/folder';

describe('requests folder', () => {
  it('defaults to plainwire, honors plainwire.requestsFolder', () => {
    expect(pickFolderSetting(undefined)).toBe('plainwire');
    expect(pickFolderSetting('  ')).toBe('plainwire');
    expect(pickFolderSetting(' reqs ')).toBe('reqs');
  });
});
