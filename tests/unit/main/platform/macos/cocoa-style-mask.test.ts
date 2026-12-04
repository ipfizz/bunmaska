import { describe, expect, test } from 'bun:test';
import {
  type CocoaWindowStyle,
  computeWindowStyleMask,
  STANDARD_WINDOW_STYLE,
} from '../../../../../src/main/platform/macos/cocoa-style-mask';

describe('computeWindowStyleMask', () => {
  test("sets AppKit's NSWindowStyleMask bit for each flag that is true", () => {
    const cases: ReadonlyArray<readonly [CocoaWindowStyle, number]> = [
      [{}, 0],
      [{ titled: true }, 1],
      [{ closable: true }, 2],
      [{ miniaturizable: true }, 4],
      [{ resizable: true }, 8],
      [{ titled: true, closable: true, resizable: true }, 11],
      [{ titled: true, resizable: false }, 1],
      [STANDARD_WINDOW_STYLE, 15],
    ];
    for (const [style, mask] of cases) {
      expect(computeWindowStyleMask(style)).toBe(mask);
    }
  });
});
