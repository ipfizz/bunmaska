import { FFIType, JSCallback } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { reportCallbackError } from '../../../common/report-error';
import { cstr } from '../cstr';
import { registerWindowClass, WINDOW_COLOR_BRUSH, wstr } from './win32';
import {
  WS_CHILD,
  WS_CLIPCHILDREN,
  WS_MAXIMIZEBOX,
  WS_OVERLAPPEDWINDOW,
  WS_THICKFRAME,
  WS_VISIBLE,
} from './win32-constants';
import { loadKernel32, loadOle32, loadUser32 } from './win32-ffi';
import { loadShell32 } from './win32-shell-ffi';
import { handleFrameMessage } from './windows-frame-proc';

// The WKView's direct host must keep the native DefWindowProcW: WebKit's re-entrant
// flood during a load crashes a JSCallback WndProc (D043). Only the top-level frame,
// above that native child, runs a JSCallback proc.

const NATIVE_WINDOW_CLASS_NAME = 'BunmaskaNativeWindow';
const FRAME_WINDOW_CLASS_NAME = 'BunmaskaFrameWindow';
const CW_USEDEFAULT = -0x80000000;
const IDC_ARROW = 32512;

let oleInitialized = false;
let classRegistered = false;

/** Initialise OLE on this thread once; WinCairo WebKit requires it. */
export const ensureOleInitialized = (): void => {
  if (oleInitialized) {
    return;
  }
  // S_FALSE (already initialised) is fine; RPC_E_CHANGED_MODE (an MTA thread) is not.
  const hr = loadOle32().symbols.OleInitialize(null);
  if (hr < 0) {
    throw new FFIError(`OleInitialize failed: 0x${(hr >>> 0).toString(16)}`);
  }
  oleInitialized = true;
};

const ensureNativeWindowClass = (): bigint => {
  const kernel32 = loadKernel32();
  const hInstance = kernel32.symbols.GetModuleHandleW(null);
  if (classRegistered) {
    return hInstance;
  }
  // The class proc IS the native DefWindowProcW, never a JSCallback (D043).
  const user32Module = kernel32.symbols.GetModuleHandleW(wstr('user32.dll'));
  const defWindowProc = kernel32.symbols.GetProcAddress(user32Module, cstr('DefWindowProcW'));
  if (defWindowProc === 0n) {
    throw new FFIError('GetProcAddress(DefWindowProcW) failed');
  }
  const user32 = loadUser32().symbols;
  registerWindowClass(user32, NATIVE_WINDOW_CLASS_NAME, defWindowProc, hInstance, {
    cursor: user32.LoadCursorW(0n, BigInt(IDC_ARROW)),
    background: WINDOW_COLOR_BRUSH,
  });
  classRegistered = true;
  return hInstance;
};

/**
 * The executable's first icon group (`bunmaska build` embeds the app's), as Electron's windows
 * show it; none leaves the system's generic icon. Kept for the process, as the class is.
 */
const executableIcons = (): { icon?: bigint; smallIcon?: bigint } => {
  const large = new BigUint64Array(1);
  const small = new BigUint64Array(1);
  if (loadShell32().symbols.ExtractIconExW(wstr(process.execPath), 0, large, small, 1) === 0) {
    return {};
  }
  return { icon: large[0] ?? 0n, smallIcon: small[0] ?? 0n };
};

let frameClassRegistered = false;
// Retained for the process: the registered class calls this proc until exit.
let frameWndProc: JSCallback | undefined;

/** Register the top-level frame class and its JSCallback proc once; returns the `HINSTANCE`. */
const ensureFrameWindowClass = (): bigint => {
  const kernel32 = loadKernel32();
  const hInstance = kernel32.symbols.GetModuleHandleW(null);
  if (frameClassRegistered) {
    return hInstance;
  }
  const user32 = loadUser32();
  frameWndProc = new JSCallback(
    (hwnd: bigint, message: number, wParam: bigint, lParam: bigint): bigint => {
      let handled: boolean;
      try {
        handled = handleFrameMessage(hwnd, message, wParam, lParam);
      } catch (error) {
        // A throwing JS handler must never propagate into the native WndProc.
        reportCallbackError(error);
        handled = true;
      }
      return handled ? 0n : user32.symbols.DefWindowProcW(hwnd, message, wParam, lParam);
    },
    { args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i64 },
  );
  const frameWndProcPtr = frameWndProc.ptr;
  if (frameWndProcPtr === null) {
    throw new FFIError('frame window: failed to allocate the WndProc trampoline');
  }
  // A brush paints what a drag-resize exposes before the view catches up.
  registerWindowClass(user32.symbols, FRAME_WINDOW_CLASS_NAME, BigInt(frameWndProcPtr), hInstance, {
    cursor: user32.symbols.LoadCursorW(0n, BigInt(IDC_ARROW)),
    background: WINDOW_COLOR_BRUSH,
    ...executableIcons(),
  });
  frameClassRegistered = true;
  return hInstance;
};

export const createNativeChildHost = (
  parentHwnd: bigint,
  width: number,
  height: number,
): bigint => {
  const hInstance = ensureNativeWindowClass();
  const hwnd = loadUser32().symbols.CreateWindowExW(
    0,
    wstr(NATIVE_WINDOW_CLASS_NAME),
    wstr(''),
    (WS_CHILD | WS_VISIBLE | WS_CLIPCHILDREN) >>> 0,
    0,
    0,
    width,
    height,
    parentHwnd,
    0n,
    hInstance,
    null,
  );
  if (hwnd === 0n) {
    throw new FFIError('CreateWindowExW returned NULL for the web-host child');
  }
  return hwnd;
};

/**
 * A frameless window keeps a framed one's style, as Electron's does: the caption makes maximize
 * stop at the taskbar, the sizing frame gives it snap; WM_NCCALCSIZE then hides both.
 */
const computeStyle = (resizable: boolean | undefined): number => {
  let style = WS_CLIPCHILDREN | WS_OVERLAPPEDWINDOW;
  if (resizable === false) {
    style &= ~(WS_THICKFRAME | WS_MAXIMIZEBOX);
  }
  return style >>> 0;
};

/** A hidden top-level frame window at the system's default position, `width` x `height` pixels. */
export const createFrameWindow = (
  title: string,
  width: number,
  height: number,
  resizable: boolean | undefined,
): bigint => {
  ensureOleInitialized();
  const hInstance = ensureFrameWindowClass();
  const hwnd = loadUser32().symbols.CreateWindowExW(
    0,
    wstr(FRAME_WINDOW_CLASS_NAME),
    wstr(title),
    computeStyle(resizable),
    CW_USEDEFAULT,
    0,
    width,
    height,
    0n,
    0n,
    hInstance,
    null,
  );
  if (hwnd === 0n) {
    throw new FFIError('CreateWindowExW returned NULL');
  }
  return hwnd;
};
