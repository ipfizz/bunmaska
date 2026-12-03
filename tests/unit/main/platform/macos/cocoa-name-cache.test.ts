import { describe, expect, test } from 'bun:test';
import { BunmaskaError } from '../../../../../src/common/errors';
import {
  NameCache,
  throwOnMissingClass,
} from '../../../../../src/main/platform/macos/cocoa-name-cache';

describe('NameCache', () => {
  test('resolves each name once and keeps one value per name', () => {
    const calls: string[] = [];
    const cache = new NameCache((name) => {
      calls.push(name);
      return BigInt(calls.length);
    });
    const window = cache.get('NSWindow');
    const app = cache.get('NSApplication');
    expect(cache.get('NSWindow')).toBe(window);
    expect(app).not.toBe(window);
    expect(calls).toEqual(['NSWindow', 'NSApplication']);
  });

  test('a missing class throws and is looked up again on the next get', () => {
    let lookups = 0;
    const cache = new NameCache(
      throwOnMissingClass(() => {
        lookups += 1;
        return lookups === 1 ? 0n : 99n;
      }),
    );
    expect(() => cache.get('LateLoaded')).toThrow(BunmaskaError);
    expect(cache.get('LateLoaded')).toBe(99n);
    expect(lookups).toBe(2);
  });
});
