import { describe, expect, test } from 'bun:test';
import { defaultBundleId } from '../../../src/cli/build-macos';

describe('defaultBundleId', () => {
  test('namespaces the slug under com.bunmaska', () => {
    expect(defaultBundleId('My App')).toBe('com.bunmaska.my-app');
  });

  test('refuses a name with no Latin letters, which every such app would share', () => {
    expect(() => defaultBundleId('Заметки')).toThrow(/--id/);
  });
});
