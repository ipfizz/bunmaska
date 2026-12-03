import { describe, expect, test } from 'bun:test';
import { ptr } from 'bun:ffi';
import { wstr } from '../../../../../src/main/platform/windows/win32';
import { isColorSetChange } from '../../../../../src/main/platform/windows/windows-native-theme';

const WM_SETTINGCHANGE = 0x001a;
const WM_DISPLAYCHANGE = 0x007e;

describe('isColorSetChange', () => {
  test('a WM_SETTINGCHANGE naming ImmersiveColorSet is a light/dark switch', () => {
    const colorSet = wstr('ImmersiveColorSet');
    expect(isColorSetChange(WM_SETTINGCHANGE, BigInt(ptr(colorSet)))).toBe(true);
    expect(isColorSetChange(WM_DISPLAYCHANGE, BigInt(ptr(colorSet)))).toBe(false);
    expect(colorSet.length).toBe(36);
  });

  test('another setting, or none named, is not', () => {
    const policy = wstr('Policy');
    expect(isColorSetChange(WM_SETTINGCHANGE, BigInt(ptr(policy)))).toBe(false);
    expect(isColorSetChange(WM_SETTINGCHANGE, 0n)).toBe(false);
    expect(policy.length).toBe(14);
  });
});
