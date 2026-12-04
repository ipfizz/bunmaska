import type { Rect } from '../native';
import {
  GWL_EXSTYLE,
  GWL_STYLE,
  SWP_FRAMECHANGED,
  SWP_NOACTIVATE,
  SWP_NOMOVE,
  SWP_NOSIZE,
  SWP_NOZORDER,
  WS_CLIPCHILDREN,
  WS_MAXIMIZEBOX,
  WS_POPUP,
  WS_THICKFRAME,
  WS_VISIBLE,
} from './win32-constants';
import { loadUser32 } from './win32-ffi';
import type { FramelessState } from './windows-frameless';
import { windowScale } from './windows-screen';

// Style and z-order operations on a frame window's HWND (windows-window.ts drives them).

const STYLE_RESIZABLE = BigInt(WS_THICKFRAME | WS_MAXIMIZEBOX);
/** A fullscreen window: no caption or border. */
export const FULLSCREEN_STYLE = BigInt((WS_POPUP | WS_CLIPCHILDREN) >>> 0);
/** A style swap's repositioning; without SWP_NOACTIVATE it would raise and focus the window. */
const RESTYLE_SWP = SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED;
/** `hWndInsertAfter` sentinels for {@link setTopmost}. */
const HWND_TOPMOST = 0xffffffffffffffffn; // (HWND)-1
const HWND_NOTOPMOST = 0xfffffffffffffffen; // (HWND)-2
const WS_EX_LAYERED = 0x00080000n;
const LWA_ALPHA = 0x02;
const TPM_RETURNCMD = 0x0100;
const TPM_RIGHTBUTTON = 0x0002;

export const windowStyle = (hwnd: bigint): bigint =>
  loadUser32().symbols.GetWindowLongPtrW(hwnd, GWL_STYLE);

/** Swap in `style`, keeping the window's visibility (a swap must never show or hide it), at `rect` pixels. */
export const restyleWindow = (hwnd: bigint, style: bigint, rect: Rect): void => {
  const user32 = loadUser32().symbols;
  const visible = windowStyle(hwnd) & BigInt(WS_VISIBLE);
  user32.SetWindowLongPtrW(hwnd, GWL_STYLE, (style & ~BigInt(WS_VISIBLE)) | visible);
  user32.SetWindowPos(hwnd, 0n, rect.x, rect.y, rect.width, rect.height, RESTYLE_SWP);
};

/** Add or drop the sizing frame and the maximize box; WM_NCCALCSIZE recomputes the frame. */
export const setResizableStyle = (hwnd: bigint, resizable: boolean): void => {
  const user32 = loadUser32().symbols;
  const style = windowStyle(hwnd);
  user32.SetWindowLongPtrW(
    hwnd,
    GWL_STYLE,
    resizable ? style | STYLE_RESIZABLE : style & ~STYLE_RESIZABLE,
  );
  user32.SetWindowPos(hwnd, 0n, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | RESTYLE_SWP);
};

/** `[0, 1]` through a layered window's alpha. */
export const setWindowOpacity = (hwnd: bigint, opacity: number): void => {
  const user32 = loadUser32().symbols;
  const exStyle = user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
  user32.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, exStyle | WS_EX_LAYERED);
  const alpha = Math.max(0, Math.min(255, Math.round(opacity * 255)));
  user32.SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA);
};

export const setTopmost = (hwnd: bigint, flag: boolean): void => {
  loadUser32().symbols.SetWindowPos(
    hwnd,
    flag ? HWND_TOPMOST : HWND_NOTOPMOST,
    0,
    0,
    0,
    0,
    SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
  );
};

/** What a frameless page may ask of the window now, by its style and state. */
export const framelessState = (hwnd: bigint, fullscreen: boolean): FramelessState => {
  const style = windowStyle(hwnd);
  const maximized = loadUser32().symbols.IsZoomed(hwnd) !== 0;
  return {
    canResize: !fullscreen && !maximized && (style & BigInt(WS_THICKFRAME)) !== 0n,
    canMaximize: !fullscreen && (style & BigInt(WS_MAXIMIZEBOX)) !== 0n,
  };
};

/**
 * Track `menuHandle` at the content-relative DIP point and destroy it; the chosen command id, 0
 * when dismissed. Modal: Bun stalls until the menu closes.
 */
export const trackPopupMenu = (hwnd: bigint, menuHandle: bigint, x: number, y: number): number => {
  const user32 = loadUser32().symbols;
  // Client pixels, then screen pixels (an in/out POINT).
  const scale = windowScale(hwnd);
  const point = new Int32Array([Math.round(x * scale), Math.round(y * scale)]);
  user32.ClientToScreen(hwnd, point);
  const command = user32.TrackPopupMenu(
    menuHandle,
    TPM_RETURNCMD | TPM_RIGHTBUTTON,
    point[0] ?? 0,
    point[1] ?? 0,
    0,
    hwnd,
    null,
  );
  user32.DestroyMenu(menuHandle);
  return command;
};
