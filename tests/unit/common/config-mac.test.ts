import { describe, expect, test } from 'bun:test';
import { validateConfig } from '../../../src/common/config-schema';
import { InvalidArgumentError } from '../../../src/common/errors';

describe('validateConfig mac block', () => {
  test('accepts URL schemes, extra Info.plist keys and entitlements', () => {
    const mac = {
      protocols: ['myapp', 'my-app+x'],
      extendInfo: {
        NSCameraUsageDescription: 'Calls use the camera.',
        LSUIElement: true,
        Custom: { sizes: [1, 2.5], names: ['a'] },
      },
      entitlements: ['com.apple.security.device.camera'],
    };
    expect(validateConfig({ mac })).toEqual({ mac });
  });

  test('refuses an Info.plist key the build writes from name, id, version or icon', () => {
    for (const key of [
      'CFBundleIdentifier',
      'CFBundleExecutable',
      'CFBundleVersion',
      'CFBundleIconFile',
    ]) {
      expect(() => validateConfig({ mac: { extendInfo: { [key]: 'x' } } })).toThrow(key);
    }
  });

  test('refuses a value a property list cannot hold', () => {
    for (const bad of [
      null,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      () => 1,
      new Date(0),
      [undefined],
    ]) {
      expect(() => validateConfig({ mac: { extendInfo: { Key: bad } } })).toThrow(
        InvalidArgumentError,
      );
    }
  });

  test('refuses a URL scheme that is not one', () => {
    for (const bad of ['my app', '1app', 'myapp://', '']) {
      expect(() => validateConfig({ mac: { protocols: [bad] } })).toThrow('mac.protocols');
    }
  });

  test('refuses URL schemes set both ways', () => {
    expect(() =>
      validateConfig({ mac: { protocols: ['a'], extendInfo: { CFBundleURLTypes: [] } } }),
    ).toThrow('CFBundleURLTypes');
  });

  test('refuses an empty entitlement name', () => {
    expect(() => validateConfig({ mac: { entitlements: [''] } })).toThrow('mac.entitlements');
  });
});
