import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { nsString } from '../../../src/main/platform/macos/cocoa-foundation';
import {
  msgSendF64,
  msgSendI64,
  msgSendPtr,
  msgSendPtrPtr,
  msgSendU8,
} from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { macosSystemPreferencesBackend as preferences } from '../../../src/main/platform/macos/cocoa-system-preferences';
import type { Handle } from '../../../src/main/platform/macos/objc';

const isMac = currentPlatform() === 'macos';
const microphone = isMac ? preferences.getMediaAccessStatus?.('microphone') : undefined;
const sel = (name: string): Handle => cocoa().selectors.get(name);
const cls = (name: string): Handle => cocoa().classes.get(name);

const withDeadline = <T>(promise: Promise<T>, ms: number): Promise<T | 'timeout'> =>
  Promise.race([promise, Bun.sleep(ms).then(() => 'timeout' as const)]);

/** `registerDefaults:` is a volatile domain: nothing reaches the user's preferences on disk. */
const registerDefaults = (values: Record<string, Handle>): void => {
  const dictionary = cocoa().msgSend(cls('NSMutableDictionary'), sel('dictionary'));
  for (const [key, value] of Object.entries(values)) {
    msgSendPtrPtr(dictionary, sel('setObject:forKey:'), value, nsString(key));
  }
  const defaults = cocoa().msgSend(cls('NSUserDefaults'), sel('standardUserDefaults'));
  msgSendPtr(defaults, sel('registerDefaults:'), dictionary);
};

const nsArray = (...items: Handle[]): Handle => {
  const array = cocoa().msgSend(cls('NSMutableArray'), sel('array'));
  for (const item of items) {
    msgSendPtr(array, sel('addObject:'), item);
  }
  return array;
};

describe.skipIf(!isMac)('cocoa-system-preferences', () => {
  test("getUserDefault reads each of Electron's types, and a missing key as its zero value", () => {
    registerDefaults({
      BunmaskaTestString: nsString('hello'),
      BunmaskaTestBoolean: msgSendU8(cls('NSNumber'), sel('numberWithBool:'), 1),
      BunmaskaTestInteger: msgSendI64(cls('NSNumber'), sel('numberWithInteger:'), -42n),
      BunmaskaTestDouble: msgSendF64(cls('NSNumber'), sel('numberWithDouble:'), 1.1),
      BunmaskaTestUrl: nsString('/tmp/bunmaska'),
      BunmaskaTestArray: nsArray(
        nsString('a'),
        msgSendI64(cls('NSNumber'), sel('numberWithInteger:'), 1n),
      ),
      BunmaskaTestDictionary: msgSendPtrPtr(
        cls('NSDictionary'),
        sel('dictionaryWithObject:forKey:'),
        nsString('v'),
        nsString('k'),
      ),
    });
    const read = preferences.getUserDefault ?? (() => undefined);
    expect(read('BunmaskaTestString', 'string')).toBe('hello');
    expect(read('BunmaskaTestBoolean', 'boolean')).toBe(true);
    expect(read('BunmaskaTestInteger', 'integer')).toBe(-42);
    expect(read('BunmaskaTestDouble', 'double')).toBe(1.1);
    expect(read('BunmaskaTestDouble', 'float')).toBe(Math.fround(1.1));
    expect(read('BunmaskaTestUrl', 'url')).toBe('file:///tmp/bunmaska');
    expect(read('BunmaskaTestArray', 'array')).toEqual(['a', 1]);
    expect(read('BunmaskaTestDictionary', 'dictionary')).toEqual({ k: 'v' });
    expect(
      ['string', 'boolean', 'integer', 'url', 'array', 'dictionary'].map((type) =>
        read('BunmaskaTestMissing', type as 'string'),
      ),
    ).toEqual(['', false, 0, '', [], {}]);
  });

  test('getUserDefault reads the global domain as `defaults read -g` does', () => {
    const shell = Bun.spawnSync(['defaults', 'read', '-g', 'AppleLocale']);
    const expected = shell.exitCode === 0 ? shell.stdout.toString().trim() : '';
    expect(preferences.getUserDefault?.('AppleLocale', 'string')).toBe(expected);
  });

  test('getAccentColor is RRGGBBAA in uppercase hex, as Electron returns it', () => {
    expect(preferences.getAccentColor?.()).toMatch(/^[0-9A-F]{8}$/);
  });

  test("getMediaAccessStatus answers one of Electron's statuses for each media type", () => {
    for (const media of ['microphone', 'camera', 'screen'] as const) {
      expect(['not-determined', 'granted', 'denied', 'restricted']).toContain(
        preferences.getMediaAccessStatus?.(media) ?? 'unknown',
      );
    }
  });

  // Undetermined, macOS would prompt whoever runs the tests: only a setting already made is asked.
  test.skipIf(microphone !== 'granted' && microphone !== 'denied')(
    'askForMediaAccess answers a setting already made, as getMediaAccessStatus reports it',
    async () => {
      const answer = preferences.askForMediaAccess?.('microphone') ?? Promise.resolve(undefined);
      expect(await withDeadline(answer, 5000)).toBe(microphone === 'granted');
    },
  );
});
