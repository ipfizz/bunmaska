import { describe, expect, test } from 'bun:test';
import {
  createNotifyIcon,
  removeAllNotifyIcons,
} from '../../../../../src/main/platform/windows/windows-notify-icon';

const NIM_ADD = 0;
const NIM_DELETE = 2;

/** Native stand-ins recording each Shell_NotifyIconW operation and window teardown. */
const recordingDeps = (calls: string[]) => ({
  createWindow: () => ({ hwnd: 5n, destroy: () => calls.push('destroy window') }),
  notify: (operation: number) => {
    calls.push(`notify ${operation}`);
    return true;
  },
  stockIcon: () => 1n,
});

describe('removeAllNotifyIcons', () => {
  test('runs at exit and removes every live icon once, so none is left in the notification area', () => {
    const calls: string[] = [];
    const icon = createNotifyIcon(0x8001, () => undefined, recordingDeps(calls));
    icon.add({});
    expect(process.listeners('exit')).toContain(removeAllNotifyIcons);
    removeAllNotifyIcons();
    icon.remove();
    expect(calls).toEqual([`notify ${NIM_ADD}`, `notify ${NIM_DELETE}`, 'destroy window']);
  });

  test('keeps removing the others when one icon fails, since a throw would end the exit hooks', () => {
    const calls: string[] = [];
    const failing = createNotifyIcon(0x8001, () => undefined, {
      ...recordingDeps(calls),
      createWindow: () => ({
        hwnd: 6n,
        destroy: () => {
          throw new Error('DestroyWindow failed');
        },
      }),
    });
    createNotifyIcon(0x8001, () => undefined, recordingDeps(calls));
    expect(() => removeAllNotifyIcons()).not.toThrow();
    failing.remove();
    expect(calls).toEqual([`notify ${NIM_DELETE}`, `notify ${NIM_DELETE}`, 'destroy window']);
  });
});
