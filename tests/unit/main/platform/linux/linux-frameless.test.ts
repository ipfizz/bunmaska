import { describe, expect, test } from 'bun:test';
import { windowOpFor } from '../../../../../src/main/platform/linux/linux-frameless';

const message = (value: unknown): string => JSON.stringify(value);

describe('windowOpFor', () => {
  test('a press on a drag region moves the window', () => {
    expect(windowOpFor(message({ op: 'drag' }), true)).toEqual({ kind: 'move' });
  });

  test('a press on the border resizes from that edge, as GdkSurfaceEdge numbers it', () => {
    expect(windowOpFor(message({ op: 'resize', edge: 'nw', drag: false }), true)).toEqual({
      kind: 'resize',
      edge: 0,
    });
    expect(windowOpFor(message({ op: 'resize', edge: 'se', drag: false }), true)).toEqual({
      kind: 'resize',
      edge: 7,
    });
  });

  test('a window that cannot resize moves from a border drag region, else ignores the press', () => {
    expect(windowOpFor(message({ op: 'resize', edge: 'n', drag: true }), false)).toEqual({
      kind: 'move',
    });
    expect(windowOpFor(message({ op: 'resize', edge: 'n', drag: false }), false)).toBeUndefined();
  });

  test('a malformed or unknown op starts nothing', () => {
    expect(windowOpFor('not json', true)).toBeUndefined();
    expect(windowOpFor(message(null), true)).toBeUndefined();
    expect(windowOpFor(message({ op: 'close' }), true)).toBeUndefined();
    expect(windowOpFor(message({ op: 'resize', edge: 'up', drag: false }), true)).toBeUndefined();
  });
});
