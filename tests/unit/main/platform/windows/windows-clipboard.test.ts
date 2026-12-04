import { describe, expect, test } from 'bun:test';
import { openWithRetry } from '../../../../../src/main/platform/windows/windows-clipboard';

describe('openWithRetry', () => {
  test('sleeps between attempts until the clipboard opens', () => {
    const results = [false, false, true];
    const sleeps: number[] = [];
    expect(
      openWithRetry(
        () => results.shift() ?? false,
        (ms) => sleeps.push(ms),
      ),
    ).toBe(true);
    expect(sleeps).toEqual([5, 5]);
  });

  test('gives up after a bounded wait when another process keeps it', () => {
    const sleeps: number[] = [];
    expect(
      openWithRetry(
        () => false,
        (ms) => sleeps.push(ms),
      ),
    ).toBe(false);
    expect(sleeps.reduce((total, ms) => total + ms, 0)).toBeLessThanOrEqual(50);
  });
});
