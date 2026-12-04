import type { NativeWindowOptions, Rect } from '../native';
import { SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER } from './win32-constants';
import { loadUser32 } from './win32-ffi';
import { NativeWin32Window } from './windows-native-window';
import {
  centerIn,
  dipRectOf,
  monitorRectsForWindow,
  physicalRectOf,
  scaleAt,
  windowScale,
} from './windows-screen';

// Geometry crosses the seam in DIPs, Electron's unit, and is pixels below it (windows-dpi.ts).

/** A hidden WebKit host frame of `options`' DIP size; it hides on close, never destroys (D043). */
export const createHostFrame = (options: NativeWindowOptions): NativeWin32Window => {
  // A new window opens on the primary monitor, whose top-left is (0, 0).
  const scale = scaleAt({ x: 0, y: 0, width: 0, height: 0 });
  const frame = new NativeWin32Window({
    title: options.title,
    width: Math.round(options.width * scale),
    height: Math.round(options.height * scale),
    show: false,
    destroyOnClose: false,
    ...(options.resizable !== undefined ? { resizable: options.resizable } : {}),
    ...(options.frame !== undefined ? { frame: options.frame } : {}),
  });
  if (windowScale(frame.hwnd()) !== scale) {
    setDipSize(frame, options.width, options.height); // it opened on a monitor of another scale
  }
  return frame;
};

export const getDipBounds = (frame: NativeWin32Window): Rect => dipRectOf(frame.getBounds());

export const setDipBounds = (frame: NativeWin32Window, bounds: Rect): void => {
  frame.setWindowRect(physicalRectOf(bounds), SWP_NOZORDER | SWP_NOACTIVATE);
};

/** At the scale of the monitor the window is on, keeping its position. */
export const setDipSize = (frame: NativeWin32Window, width: number, height: number): void => {
  const scale = scaleAt(frame.getBounds());
  frame.setWindowRect(
    { x: 0, y: 0, width: Math.round(width * scale), height: Math.round(height * scale) },
    SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
  );
};

/** A move to a monitor of another scale takes the size Windows suggests, keeping its DIP size. */
export const setDipPosition = (frame: NativeWin32Window, x: number, y: number): void => {
  const { width, height } = getDipBounds(frame);
  const { x: left, y: top } = physicalRectOf({ x, y, width, height });
  const flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
  loadUser32().symbols.SetWindowPos(frame.hwnd(), 0n, left, top, 0, 0, flags);
};

/** Centre in the work area of the window's monitor, all in pixels. */
export const centerFrame = (frame: NativeWin32Window): void => {
  const { width, height } = frame.getBounds();
  const { x, y } = centerIn(monitorRectsForWindow(frame.hwnd()).workArea, width, height);
  const flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
  loadUser32().symbols.SetWindowPos(frame.hwnd(), 0n, x, y, 0, 0, flags);
};
