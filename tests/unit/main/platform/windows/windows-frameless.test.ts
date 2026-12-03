import { describe, expect, test } from 'bun:test';
import { windowOpFor } from '../../../../../src/main/platform/windows/windows-frameless';

const HTLEFT = 10;
const HTTOPLEFT = 13;
const HTBOTTOMRIGHT = 17;

const free = { canResize: true, canMaximize: true };
const fixed = { canResize: false, canMaximize: false };
const op = (message: object) => JSON.stringify(message);

describe('windowOpFor', () => {
  test("a border press resizes from that edge with the system's hit-test code", () => {
    expect(windowOpFor(op({ op: 'resize', edge: 'w', drag: false }), free)).toEqual({
      kind: 'resize',
      hitTest: HTLEFT,
    });
    expect(windowOpFor(op({ op: 'resize', edge: 'nw', drag: false }), free)).toEqual({
      kind: 'resize',
      hitTest: HTTOPLEFT,
    });
    expect(windowOpFor(op({ op: 'resize', edge: 'se', drag: true }), free)).toEqual({
      kind: 'resize',
      hitTest: HTBOTTOMRIGHT,
    });
  });

  test('a window that cannot resize moves from a drag-region border and ignores the rest', () => {
    expect(windowOpFor(op({ op: 'resize', edge: 'n', drag: true }), fixed)).toEqual({
      kind: 'drag',
    });
    expect(windowOpFor(op({ op: 'resize', edge: 'n', drag: false }), fixed)).toBeUndefined();
  });

  test("a drag region's double-click toggles maximize, as a title bar's does, if it may", () => {
    expect(windowOpFor(op({ op: 'drag', clicks: 2 }), free)).toEqual({ kind: 'toggleMaximize' });
    expect(windowOpFor(op({ op: 'drag', clicks: 2 }), fixed)).toBeUndefined();
    expect(windowOpFor(op({ op: 'drag' }), fixed)).toEqual({ kind: 'drag' });
    expect(windowOpFor(op({ op: 'drag', clicks: 3 }), free)).toEqual({ kind: 'drag' });
  });

  test('the controls pass through; anything else is dropped', () => {
    expect(windowOpFor(op({ op: 'minimize' }), fixed)).toEqual({ kind: 'minimize' });
    expect(windowOpFor(op({ op: 'close' }), fixed)).toEqual({ kind: 'close' });
    for (const json of ['{', 'null', '7', op({ op: 'explode' }), op({ op: 'resize', edge: 'x' })]) {
      expect(windowOpFor(json, free)).toBeUndefined();
    }
  });
});
