import { type Pointer, toArrayBuffer } from 'bun:ffi';
import { SWP_NOACTIVATE, SWP_NOZORDER, WM_CLOSE } from './win32-constants';
import { loadUser32 } from './win32-ffi';
import { refitView, requestClose, windowRegistry } from './windows-frame-registry';
import { windowScale } from './windows-screen';

const WM_COMMAND = 0x0111;
const WM_SETFOCUS = 0x0007;
const WM_SIZE = 0x0005;
const SIZE_MINIMIZED = 1n;
const WM_GETMINMAXINFO = 0x0024;
/** `MINMAXINFO` is five POINTs; ptMinTrackSize is the fourth (x@24, y@28). */
const MINMAXINFO_SIZE = 40;
const WM_NCCALCSIZE = 0x0083;
const WM_DPICHANGED = 0x02e0;
/** NCCALCSIZE_PARAMS.rgrc[0], and WM_DPICHANGED's suggested rect: left, top, right, bottom. */
const RECT_SIZE = 16;

/** Frame-proc messages handled here; `false` falls through to `DefWindowProcW`. */
export const handleFrameMessage = (
  hwnd: bigint,
  message: number,
  wParam: bigint,
  lParam: bigint,
): boolean => {
  const handlers = windowRegistry.get(hwnd);
  if (message === WM_CLOSE) {
    // Never forward: DefWindowProcW would DestroyWindow a live WebKit host (D043).
    if (handlers !== undefined) {
      requestClose(hwnd, handlers);
    }
    return true;
  }
  // Frameless: the whole window is client area, so no caption or border shows. A maximized
  // window overhangs the work area by its frame on every side, which is inset again (Chromium).
  if (message === WM_NCCALCSIZE && wParam !== 0n && handlers?.frameless === true) {
    const rect = new Int32Array(toArrayBuffer(Number(lParam) as Pointer, 0, RECT_SIZE));
    const user32 = loadUser32().symbols;
    if (user32.IsZoomed(hwnd) !== 0) {
      const [left = 0, top = 0] = rect;
      user32.DefWindowProcW(hwnd, message, wParam, lParam);
      rect[1] = top + ((rect[0] ?? left) - left);
    }
    return true;
  }
  // The window crossed to a monitor of another scale: take the size Windows suggests, which keeps
  // its DIP size, unless setWindowRect is placing it at a size already computed for that scale.
  if (message === WM_DPICHANGED && handlers !== undefined) {
    if (!handlers.placing) {
      const [left = 0, top = 0, right = 0, bottom = 0] = new Int32Array(
        toArrayBuffer(Number(lParam) as Pointer, 0, RECT_SIZE),
      );
      loadUser32().symbols.SetWindowPos(
        hwnd,
        0n,
        left,
        top,
        right - left,
        bottom - top,
        SWP_NOZORDER | SWP_NOACTIVATE,
      );
    }
    handlers.dpiChanged?.();
    return true;
  }
  // Inside a modal size loop too, where the pump's poll cannot run: the view follows the drag.
  if (message === WM_SIZE && wParam !== SIZE_MINIMIZED && handlers !== undefined) {
    refitView(handlers, Number(lParam & 0xffffn), Number((lParam >> 16n) & 0xffffn));
    return false;
  }
  // DefWindowProc gives an activated frame the focus itself, and a frame's keystrokes are lost.
  if (message === WM_SETFOCUS && handlers?.focusTarget !== undefined) {
    const target = handlers.focusTarget();
    if (target !== 0n) {
      loadUser32().symbols.SetFocus(target);
      return true;
    }
    return false;
  }
  if (message === WM_GETMINMAXINFO && handlers !== undefined) {
    const info = new Int32Array(toArrayBuffer(Number(lParam) as Pointer, 0, MINMAXINFO_SIZE));
    // At the window's current scale, so the minimum follows it from monitor to monitor.
    const scale = windowScale(hwnd);
    if (handlers.minWidth > 0) {
      info[6] = Math.round(handlers.minWidth * scale);
    }
    if (handlers.minHeight > 0) {
      info[7] = Math.round(handlers.minHeight * scale);
    }
    return false;
  }
  // A menu selection: HIWORD(wParam)=0 and lParam=0 (controls/accelerators differ).
  if (
    message === WM_COMMAND &&
    lParam === 0n &&
    wParam >> 16n === 0n &&
    handlers?.menuCommand !== undefined
  ) {
    handlers.menuCommand(Number(wParam & 0xffffn));
    return true;
  }
  return false;
};
