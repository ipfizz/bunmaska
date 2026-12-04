import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { shell } from '../../../src/main/api/shell';
import { windowsShellBackend } from '../../../src/main/platform/windows/windows-shell';

// Only the failing open runs: a success would launch a program, a browser or Explorer.
const NON_EXISTENT = 'C:\\bunmaska_definitely_not_a_real_path_zzz\\nope.txt';

describe.skipIf(currentPlatform() !== 'windows')('Windows shell backend', () => {
  test('openPath on a non-existent path returns false (no launch)', () => {
    expect(windowsShellBackend.openPath(NON_EXISTENT)).toBe(false);
  });

  test('the public shell.openPath surfaces the failure as an error string', async () => {
    const result = await shell.openPath(NON_EXISTENT);
    expect(result).toContain('Failed to open path');
  });
});
