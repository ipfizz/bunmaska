import { describe, expect, test } from 'bun:test';
import { UnsupportedPlatformError } from '../../../../src/common/errors';
import { currentPlatform, type Platform } from '../../../../src/common/platform';
import { libraryAccessor } from '../../../../src/main/platform/library-accessor';

describe('libraryAccessor', () => {
  test('opens the library once, on first call, on its own platform', () => {
    let opens = 0;
    const get = libraryAccessor(currentPlatform(), 'test', () => {
      opens += 1;
      return { value: opens };
    });
    expect(opens).toBe(0);
    expect(get()).toBe(get());
    expect(opens).toBe(1);
  });

  test('throws UnsupportedPlatformError at call time on any other platform', () => {
    const other: Platform = currentPlatform() === 'linux' ? 'macos' : 'linux';
    const get = libraryAccessor(other, 'test', () => ({}));
    expect(() => get()).toThrow(UnsupportedPlatformError);
  });
});
