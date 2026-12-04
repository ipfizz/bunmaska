import { describe, expect, test } from 'bun:test';
import { showStateEvents } from '../../../../../src/main/platform/windows/windows-window-state';

const normal = { minimized: false, maximized: false };
const maximized = { minimized: false, maximized: true };
const minimizedFromMaximized = { minimized: true, maximized: true };

describe('showStateEvents', () => {
  test('minimizing a maximized window emits minimize alone, never unmaximize', () => {
    expect(showStateEvents(maximized, true, false)).toEqual(['minimize']);
  });

  test('a window that comes back maximized emits restore, then maximize', () => {
    expect(showStateEvents(minimizedFromMaximized, false, true)).toEqual(['restore', 'maximize']);
  });

  test('a window that comes back to its normal size emits restore alone', () => {
    expect(showStateEvents(minimizedFromMaximized, false, false)).toEqual(['restore']);
  });

  test('maximize and unmaximize follow the zoom state of a shown window', () => {
    expect(showStateEvents(normal, false, true)).toEqual(['maximize']);
    expect(showStateEvents(maximized, false, false)).toEqual(['unmaximize']);
    expect(showStateEvents(maximized, false, true)).toEqual([]);
  });
});
