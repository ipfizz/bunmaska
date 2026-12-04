import { describe, expect, test } from 'bun:test';
import { dirname, join } from 'node:path';
import { blinkInitError, cefProfilePath } from '../../../../../src/main/platform/cef/cef-runtime';

describe('cefProfilePath', () => {
  test("is not userData, where requestSingleInstanceLock keeps Chromium's lock file names", () => {
    const userData = join('/Users', 'me', 'Library', 'Application Support', 'Demo');
    expect(cefProfilePath(userData)).not.toBe(userData);
    expect(dirname(cefProfilePath(userData))).toBe(userData);
  });
});

describe('blinkInitError', () => {
  test('tells a second instance on the same profile (exit code 24) from a failed start', () => {
    expect(blinkInitError(24).code).toBe('ERR_BLINK_ALREADY_RUNNING');
    expect(blinkInitError(21).code).toBe('ERR_BLINK_INIT');
    expect(blinkInitError(21).message).toContain('21');
  });
});
