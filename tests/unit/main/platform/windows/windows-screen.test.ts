import { describe, expect, test } from 'bun:test';
import { centerIn, isDisplayChange } from '../../../../../src/main/platform/windows/windows-screen';

describe('centerIn', () => {
  test('centres in a work area offset by a left-docked taskbar', () => {
    expect(centerIn({ x: 48, y: 0, width: 1872, height: 1080 }, 800, 600)).toEqual({
      x: 584,
      y: 240,
    });
  });

  test('pins a window larger than the work area to its top-left corner', () => {
    expect(centerIn({ x: 1920, y: 40, width: 1280, height: 680 }, 1600, 900)).toEqual({
      x: 1920,
      y: 40,
    });
  });
});

describe('isDisplayChange', () => {
  const WM_SETTINGCHANGE = 0x001a;
  const WM_DISPLAYCHANGE = 0x007e;
  const WM_ACTIVATEAPP = 0x001c;
  const SPI_SETWORKAREA = 0x2fn;

  test("re-reads the displays on Chromium's triggers: a mode change, the work area, activation", () => {
    expect(isDisplayChange(WM_DISPLAYCHANGE, 0n)).toBe(true);
    expect(isDisplayChange(WM_SETTINGCHANGE, SPI_SETWORKAREA)).toBe(true);
    expect(isDisplayChange(WM_ACTIVATEAPP, 1n)).toBe(true);
  });

  test('ignores other settings and the app losing activation', () => {
    expect(isDisplayChange(WM_SETTINGCHANGE, 0x7dn)).toBe(false);
    expect(isDisplayChange(WM_ACTIVATEAPP, 0n)).toBe(false);
  });
});
