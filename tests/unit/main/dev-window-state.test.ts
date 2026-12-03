import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEV_STATE_WRITE_DEBOUNCE_MS,
  devPlacement,
  makeDevWindowStateWriter,
  onAnyArea,
  parseDevState,
  readDevState,
  recordDevPreload,
} from '../../../src/main/dev-window-state';
import { tempProject } from '../../helpers/temp-project';

const DISPLAY = { x: 0, y: 0, width: 1440, height: 900 };
const displays = () => [DISPLAY];

describe('parseDevState', () => {
  test('drops garbage and degenerate parts, keeping the rest', () => {
    expect(parseDevState('not json')).toEqual({});
    expect(parseDevState('{"bounds":{"x":1,"y":2}}')).toEqual({});
    expect(parseDevState('{"bounds":{"x":0,"y":0,"width":10,"height":10}}')).toEqual({});
    expect(
      parseDevState('{"bounds":{"x":"a","y":0,"width":300,"height":200},"preloads":["/p.js",4]}'),
    ).toEqual({ preloads: ['/p.js'] });
  });
});

describe('onAnyArea', () => {
  test('keeps bounds that overlap a display and drops those on one that is gone', () => {
    expect(onAnyArea({ x: 1400, y: 850, width: 300, height: 200 }, [DISPLAY])).toBe(true);
    expect(onAnyArea({ x: 1500, y: 100, width: 300, height: 200 }, [DISPLAY])).toBe(false);
    expect(onAnyArea({ x: -400, y: 100, width: 300, height: 200 }, [DISPLAY])).toBe(false);
  });
});

describe('dev window placement', () => {
  const bounds = { x: 240, y: 180, width: 900, height: 708 };
  const requested = { width: 900, height: 680 };

  test('bounds saved by the writer come back as the same frame', async () => {
    using p = tempProject({});
    const statePath = join(p.dir, 'state.json');
    makeDevWindowStateWriter(statePath, () => bounds, requested)();
    await Bun.sleep(DEV_STATE_WRITE_DEBOUNCE_MS + 50);
    expect(devPlacement(readDevState(statePath), requested, true, displays)).toEqual({ bounds });
  });

  test('a size the code changed, or a fixed-size window, keeps only the position', () => {
    const state = { bounds, requested };
    const position = { position: { x: 240, y: 180 } };
    expect(devPlacement(state, { width: 1200, height: 680 }, true, displays)).toEqual(position);
    expect(devPlacement(state, requested, false, displays)).toEqual(position);
  });

  test('nothing is restored onto a display that is gone', () => {
    const away = { bounds: { ...bounds, x: 3000 }, requested };
    expect(devPlacement(away, requested, true, displays)).toBeUndefined();
  });
});

describe('recordDevPreload', () => {
  test("replaces the last run's preloads and keeps the saved bounds", () => {
    using p = tempProject({
      'state.json': '{"bounds":{"x":1,"y":2,"width":300,"height":200},"preloads":["/old.js"]}',
    });
    const statePath = join(p.dir, 'state.json');
    recordDevPreload(statePath, '/app/preload.js');
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    expect(state.preloads).toEqual(['/app/preload.js']);
    expect(state.bounds.width).toBe(300);
  });
});
