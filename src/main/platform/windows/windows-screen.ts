import { FFIType, JSCallback } from 'bun:ffi';
import type { Point, RawDisplay, ScreenBackend } from '../services';
import type { Rect } from '../native';
import { readRectView } from './win32';
import { WM_SETTINGCHANGE } from './win32-constants';
import { loadUser32, loadUser32Dpi } from './win32-ffi';
import { dpiScale, monitorAt, rectToDip, rectToPhysical, type ScaledMonitor } from './windows-dpi';
import { loadShcore, MDT_EFFECTIVE_DPI } from './win32-shcore-ffi';
import { createMessageWindow } from './windows-message-window';

/** `sizeof(MONITORINFO)`: cbSize(4) + rcMonitor(16) + rcWork(16) + dwFlags(4). */
const MONITORINFO_SIZE = 40;
const RC_MONITOR_OFFSET = 4;
const RC_WORK_OFFSET = 20;
const DW_FLAGS_OFFSET = 36;
const MONITORINFOF_PRIMARY = 0x1;
const MONITOR_DEFAULTTONEAREST = 2;

/** The device-pixel scale of a monitor (`dpi / 96`); best-effort, defaults to 1. */
const monitorScaleFactor = (hMonitor: bigint): number => {
  try {
    const dpiX = new Uint32Array(1);
    const dpiY = new Uint32Array(1);
    if (loadShcore().symbols.GetDpiForMonitor(hMonitor, MDT_EFFECTIVE_DPI, dpiX, dpiY) === 0) {
      return dpiScale(dpiX[0] ?? 0);
    }
  } catch {
    // shcore.dll absent (pre-Windows 8.1): fall back to a 1.0 scale.
  }
  return 1;
};

/** Every monitor handle; the JSCallback only runs inside the synchronous enumeration. */
const enumerateMonitors = (): bigint[] => {
  const handles: bigint[] = [];
  const callback = new JSCallback(
    (hMonitor: bigint): number => {
      handles.push(hMonitor);
      return 1; // continue enumeration
    },
    { args: [FFIType.u64, FFIType.u64, FFIType.ptr, FFIType.i64], returns: FFIType.i32 },
  );
  try {
    loadUser32().symbols.EnumDisplayMonitors(0n, null, callback.ptr, 0n);
  } finally {
    callback.close();
  }
  return handles;
};

/** A monitor's full rect and its taskbar-free work area, in screen pixels. */
export type MonitorRects = { readonly bounds: Rect; readonly workArea: Rect };

const readMonitorInfo = (hMonitor: bigint): MonitorRects & { readonly primary: boolean } => {
  const mi = new Uint8Array(MONITORINFO_SIZE);
  // View first, then the array itself to the call: no ptr() value can outlive mi (S09-01).
  const view = new DataView(mi.buffer);
  view.setUint32(0, MONITORINFO_SIZE, true); // cbSize
  loadUser32().symbols.GetMonitorInfoW(hMonitor, mi);
  return {
    bounds: readRectView(view, RC_MONITOR_OFFSET),
    workArea: readRectView(view, RC_WORK_OFFSET),
    primary: (view.getUint32(DW_FLAGS_OFFSET, true) & MONITORINFOF_PRIMARY) !== 0,
  };
};

/** The rects of the monitor nearest `hwnd` (its pre-minimize rect while minimized). */
export const monitorRectsForWindow = (hwnd: bigint): MonitorRects =>
  readMonitorInfo(loadUser32().symbols.MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST));

/** The origin that centres a `width` x `height` window in `area`, never above or left of it. */
export const centerIn = (area: Rect, width: number, height: number): { x: number; y: number } => ({
  x: area.x + Math.max(0, Math.floor((area.width - width) / 2)),
  y: area.y + Math.max(0, Math.floor((area.height - height) / 2)),
});

/** Every monitor, in pixels, with its scale. */
export const scaledMonitors = (): ScaledMonitor[] =>
  enumerateMonitors().map((hMonitor) => ({
    ...readMonitorInfo(hMonitor),
    scale: monitorScaleFactor(hMonitor),
  }));

/** The scale `hwnd` is drawn at: its monitor's under per-monitor awareness, else 1. */
export const windowScale = (hwnd: bigint): number =>
  dpiScale(loadUser32Dpi().symbols?.GetDpiForWindow(hwnd) ?? 0);

const centerOf = (rect: Rect): Point => ({
  x: rect.x + rect.width / 2,
  y: rect.y + rect.height / 2,
});

/** A pixel rect in DIPs, by the monitor its centre is on. */
export const dipRectOf = (rect: Rect): Rect => {
  const monitor = monitorAt(scaledMonitors(), centerOf(rect), 'physical');
  return monitor === undefined ? rect : rectToDip(rect, monitor);
};

/** A DIP rect in pixels, by the monitor its centre lands on. */
export const physicalRectOf = (rect: Rect): Rect => {
  const monitor = monitorAt(scaledMonitors(), centerOf(rect), 'dip');
  return monitor === undefined ? rect : rectToPhysical(rect, monitor);
};

/** The scale of the monitor a pixel rect's centre is on; 1 with none. */
export const scaleAt = (rect: Rect): number =>
  monitorAt(scaledMonitors(), centerOf(rect), 'physical')?.scale ?? 1;

const describeMonitor = (hMonitor: bigint): RawDisplay => {
  const info = readMonitorInfo(hMonitor);
  const monitor = { ...info, scale: monitorScaleFactor(hMonitor) };
  return {
    // A stable per-session id derived from the monitor handle.
    id: Number(hMonitor & 0x7fffffffn),
    bounds: rectToDip(info.bounds, monitor),
    workArea: rectToDip(info.workArea, monitor),
    primary: info.primary,
    scaleFactor: monitor.scale,
    rotation: 0, // ponytail: not derived; EnumDisplaySettingsW dmDisplayOrientation has it
    internal: false, // ponytail: not derived; needs the monitor's output technology
  };
};

/** WM_DISPLAYCHANGE: a monitor was added, removed or its mode changed. */
export const WM_DISPLAYCHANGE = 0x007e;
const WM_ACTIVATEAPP = 0x001c;
const SPI_SETWORKAREA = 0x2fn;

/**
 * Chromium's ScreenWin re-reads the displays on a mode change, a work-area change (the taskbar
 * moved or auto-hid) and the app's activation, which catches a scale changed while it was away.
 */
export const isDisplayChange = (message: number, wParam: bigint): boolean =>
  message === WM_DISPLAYCHANGE ||
  (message === WM_SETTINGCHANGE && wParam === SPI_SETWORKAREA) ||
  (message === WM_ACTIVATEAPP && wParam !== 0n);

export const windowsScreenBackend: ScreenBackend = {
  getDisplays(): readonly RawDisplay[] {
    return enumerateMonitors().map(describeMonitor);
  },

  getCursorScreenPoint(): Point {
    const point = new Int32Array(2);
    loadUser32().symbols.GetCursorPos(point);
    const { x, y } = dipRectOf({ x: point[0] ?? 0, y: point[1] ?? 0, width: 0, height: 0 });
    return { x, y };
  },

  observe(onChange) {
    createMessageWindow((message, wParam) => {
      if (isDisplayChange(message, wParam)) {
        onChange();
      }
    });
  },
};
