import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, test } from 'bun:test';
import { BunmaskaError } from '../../../../src/common/errors';
import {
  createSystemPreferences,
  setSystemPreferencesBackendForTesting,
} from '../../../../src/main/api/system-preferences';
import type { SystemPreferencesBackend } from '../../../../src/main/platform/services';
import { settled } from '../../../helpers/settled';

const calls: string[] = [];

const fake: SystemPreferencesBackend = {
  getMediaAccessStatus: (mediaType) => {
    calls.push(`status:${mediaType}`);
    return 'denied';
  },
  askForMediaAccess: (mediaType) => {
    calls.push(`ask:${mediaType}`);
    return Promise.resolve(true);
  },
  isTrustedAccessibilityClient: (prompt) => prompt,
  getUserDefault: (key, type) => `${key}:${type}`,
  getAccentColor: () => '007AFFFF',
};

afterEach(() => {
  calls.length = 0;
  setSystemPreferencesBackendForTesting(undefined);
});

describe('systemPreferences', () => {
  test("has Electron's members per OS: the macOS-only ones are absent elsewhere", () => {
    const names = (platform: 'macos' | 'linux' | 'windows'): string[] =>
      [
        'getMediaAccessStatus',
        'askForMediaAccess',
        'isTrustedAccessibilityClient',
        'getUserDefault',
        'getAccentColor',
      ].filter((name) => name in createSystemPreferences(platform));
    expect(names('macos')).toHaveLength(5);
    expect(names('windows')).toEqual(['getMediaAccessStatus', 'getAccentColor']);
    expect(names('linux')).toEqual(['getAccentColor']);
    expect(createSystemPreferences('linux')).toBeInstanceOf(EventEmitter);
  });

  test('refuses a media type Electron refuses, without asking the OS', async () => {
    setSystemPreferencesBackendForTesting(fake);
    const preferences = createSystemPreferences('macos');
    expect(() => preferences.getMediaAccessStatus('speaker' as 'camera')).toThrow(
      'Invalid media type',
    );
    expect(await settled(preferences.askForMediaAccess('screen' as 'camera'))).toThrow(
      'Invalid media type',
    );
    expect(calls).toEqual([]);
    expect(preferences.getMediaAccessStatus('screen')).toBe('denied');
    expect(await preferences.askForMediaAccess('camera')).toBe(true);
    expect(calls).toEqual(['status:screen', 'ask:camera']);
  });

  test('getUserDefault answers undefined for a type Electron does not know', () => {
    setSystemPreferencesBackendForTesting(fake);
    const preferences = createSystemPreferences('macos');
    expect(preferences.getUserDefault('AppleInterfaceStyle', 'string')).toBe(
      'AppleInterfaceStyle:string',
    );
    expect(preferences.getUserDefault('Key', 'color' as 'string')).toBeUndefined();
  });

  test('a member the OS backend lacks throws a named not-supported error', () => {
    setSystemPreferencesBackendForTesting({});
    let thrown: unknown;
    try {
      createSystemPreferences('linux').getAccentColor();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BunmaskaError);
    expect((thrown as BunmaskaError).code).toBe('ERR_NOT_SUPPORTED');
  });
});
