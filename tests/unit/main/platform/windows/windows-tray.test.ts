import { describe, expect, test } from 'bun:test';
import { notifyIconIdentifier } from '../../../../../src/main/platform/windows/win32-shell-ffi';
import {
  isTrayActivation,
  isTrayContextMenu,
  trackTrayMenu,
  WM_TRAYICON,
} from '../../../../../src/main/platform/windows/windows-tray';

/**
 * Pure tray-callback decoding: the icon's window message carries the icon id in
 * `wParam` and the mouse event in the low word of `lParam`. A left-button release
 * over the matching icon id is the activation; everything else is ignored. No FFI.
 */
const WM_LBUTTONUP = 0x0202;
const WM_RBUTTONUP = 0x0205;

describe('isTrayActivation', () => {
  test('a left click on the matching icon id is an activation', () => {
    expect(isTrayActivation(WM_TRAYICON, 1, WM_LBUTTONUP, 1)).toBe(true);
  });

  test('the mouse event is read from the LOW WORD of lParam', () => {
    // High word set (e.g. cursor coords packed in by some shells) must not matter.
    expect(isTrayActivation(WM_TRAYICON, 3, (42 << 16) | WM_LBUTTONUP, 3)).toBe(true);
  });

  test('a different icon id is not this tray', () => {
    expect(isTrayActivation(WM_TRAYICON, 2, WM_LBUTTONUP, 1)).toBe(false);
  });

  test('a right click is not an activation', () => {
    expect(isTrayActivation(WM_TRAYICON, 1, WM_RBUTTONUP, 1)).toBe(false);
  });

  test('an unrelated window message is ignored', () => {
    expect(isTrayActivation(0x0100, 1, WM_LBUTTONUP, 1)).toBe(false);
  });
});

describe('isTrayContextMenu', () => {
  test('a right-button release on the matching icon opens the menu; a left click does not', () => {
    expect(isTrayContextMenu(WM_TRAYICON, 1, (42 << 16) | WM_RBUTTONUP, 1)).toBe(true);
    expect(isTrayContextMenu(WM_TRAYICON, 1, WM_LBUTTONUP, 1)).toBe(false);
    expect(isTrayContextMenu(WM_TRAYICON, 2, WM_RBUTTONUP, 1)).toBe(false);
  });
});

describe('trackTrayMenu', () => {
  test('takes the foreground first and posts WM_NULL after, so an outside click closes the menu', () => {
    const calls: string[] = [];
    const user32 = {
      GetCursorPos: (point: unknown) => {
        (point as Int32Array).set([40, 50]);
        return 1;
      },
      SetForegroundWindow: (hwnd: unknown) => calls.push(`foreground ${hwnd}`),
      TrackPopupMenu: (
        menu: unknown,
        _flags: unknown,
        x: unknown,
        y: unknown,
        _r: unknown,
        hwnd: unknown,
      ) => {
        calls.push(`track ${menu} at ${x},${y} for ${hwnd}`);
        return 7;
      },
      PostMessageW: (hwnd: unknown, message: unknown) => calls.push(`post ${message} to ${hwnd}`),
      DestroyMenu: (menu: unknown) => calls.push(`destroy ${menu}`),
    };
    expect(trackTrayMenu(user32, 9n, 3n)).toBe(7);
    expect(calls).toEqual(['foreground 9', 'track 3 at 40,50 for 9', 'post 0 to 9', 'destroy 3']);
  });
});

describe('notifyIconIdentifier', () => {
  test('pads after the 4-byte cbSize, so hWnd sits at 8 and uID at 16', () => {
    const id = new DataView(notifyIconIdentifier(0x1234n, 7).buffer);
    expect(id.byteLength).toBe(40);
    expect(id.getUint32(0, true)).toBe(40);
    expect(id.getBigUint64(8, true)).toBe(0x1234n);
    expect(id.getUint32(16, true)).toBe(7);
  });
});
