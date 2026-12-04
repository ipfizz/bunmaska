import { describe, expect, test } from 'bun:test';
import {
  dpiScale,
  monitorAt,
  rectToDip,
  rectToPhysical,
  type ScaledMonitor,
} from '../../../../../src/main/platform/windows/windows-dpi';

/** A 2880x1800 primary at 150% (taskbar 72 px), and a 1920x1080 at 100% to its right. */
const primary: ScaledMonitor = {
  bounds: { x: 0, y: 0, width: 2880, height: 1800 },
  workArea: { x: 0, y: 0, width: 2880, height: 1728 },
  scale: 1.5,
};
const right: ScaledMonitor = {
  bounds: { x: 2880, y: 0, width: 1920, height: 1080 },
  workArea: { x: 2880, y: 0, width: 1920, height: 1040 },
  scale: 1,
};
/** A 3840x2160 at 200% to the primary's left. */
const left: ScaledMonitor = {
  bounds: { x: -3840, y: 0, width: 3840, height: 2160 },
  workArea: { x: -3840, y: 0, width: 3840, height: 2100 },
  scale: 2,
};

describe('dpiScale', () => {
  test('is the DPI over 96, and 1 when Windows reports none', () => {
    expect([dpiScale(96), dpiScale(144), dpiScale(192), dpiScale(0)]).toEqual([1, 1.5, 2, 1]);
  });
});

describe('rectToDip and rectToPhysical', () => {
  test('a window on a 150% primary is its pixels over 1.5, as Electron reports it', () => {
    expect(rectToDip({ x: 150, y: 300, width: 1200, height: 900 }, primary)).toEqual({
      x: 100,
      y: 200,
      width: 800,
      height: 600,
    });
    expect(rectToPhysical({ x: 100, y: 200, width: 800, height: 600 }, primary)).toEqual({
      x: 150,
      y: 300,
      width: 1200,
      height: 900,
    });
  });

  test("a monitor's top-left pixel is its DIP origin, so its own rects keep their place", () => {
    expect(rectToDip(left.bounds, left)).toEqual({ x: -3840, y: 0, width: 1920, height: 1080 });
    expect(rectToDip({ x: -3640, y: 100, width: 400, height: 300 }, left)).toEqual({
      x: -3740,
      y: 50,
      width: 200,
      height: 150,
    });
    expect(rectToDip(right.workArea, right)).toEqual(right.workArea);
  });

  test('DIP sizes survive the round trip through pixels at fractional scales', () => {
    const at125: ScaledMonitor = { ...primary, scale: 1.25 };
    for (const scaled of [primary, at125, left]) {
      for (const width of [799, 800, 801, 1023]) {
        const dip = { x: 37, y: 41, width, height: 601 };
        expect(rectToDip(rectToPhysical(dip, scaled), scaled)).toEqual(dip);
      }
    }
  });
});

describe('monitorAt', () => {
  const monitors = [left, primary, right];

  test('finds the monitor holding a point, in pixels or in DIPs', () => {
    expect(monitorAt(monitors, { x: 2000, y: 100 }, 'physical')).toBe(primary);
    expect(monitorAt(monitors, { x: 3000, y: 100 }, 'dip')).toBe(right);
    expect(monitorAt(monitors, { x: -2000, y: 100 }, 'dip')).toBe(left);
  });

  test('a point on no monitor goes to the nearest one, and no monitors to none', () => {
    // Past the primary's 1920 DIP width: the gap before the right monitor's pixel origin.
    expect(monitorAt(monitors, { x: 2000, y: 100 }, 'dip')).toBe(primary);
    expect(monitorAt(monitors, { x: 2500, y: 100 }, 'dip')).toBe(right);
    expect(monitorAt(monitors, { x: 1500, y: 2500 }, 'physical')).toBe(primary);
    expect(monitorAt([], { x: 0, y: 0 }, 'physical')).toBeUndefined();
  });
});
