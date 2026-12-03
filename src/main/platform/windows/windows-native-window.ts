import { FFIType, JSCallback, type Pointer, ptr, toArrayBuffer } from 'bun:ffi';
import { isDevRestart } from '../../dev-reload';
import { FFIError } from '../../../common/errors';
import { reportCallbackError } from '../../../common/report-error';
import { cstr } from '../cstr';
import type { Rect, WindowEventType } from '../native';
import { readRect, registerWindowClass, WINDOW_COLOR_BRUSH, wstr } from './win32';
import { loadKernel32, loadOle32, loadUser32 } from './win32-ffi';
import { loadShell32 } from './win32-shell-ffi';
import { monitorRectsForWindow, windowScale } from './windows-screen';
import { showStateEvents } from './windows-window-state';

// The WKView's direct host must keep the native DefWindowProcW: WebKit's re-entrant
// flood during a load crashes a JSCallback WndProc (D043). Only the top-level frame,
// above that native child, runs a JSCallback proc.

const NATIVE_WINDOW_CLASS_NAME = 'BunmaskaNativeWindow';
const FRAME_WINDOW_CLASS_NAME = 'BunmaskaFrameWindow';
/** Every RECT out-param; module-level so the GC can never free it under a native write (S09-01). */
const RECT = new Int32Array(4);
const rectAt = (i: number): number => RECT[i] ?? 0;
/** `sizeof(WINDOWPLACEMENT)`: length, flags, showCmd, two POINTs, then rcNormalPosition@28. */
const WINDOWPLACEMENT_SIZE = 44;
const RC_NORMAL_POSITION_OFFSET = 28;
const IDC_ARROW = 32512;
const WM_COMMAND = 0x0111;
const WM_CLOSE = 0x0010;
const WM_SETFOCUS = 0x0007;
const WM_SIZE = 0x0005;
const SIZE_MINIMIZED = 1n;
const WM_GETMINMAXINFO = 0x0024;
/** `MINMAXINFO` is five POINTs; ptMinTrackSize is the fourth (x@24, y@28). */
const MINMAXINFO_SIZE = 40;

const CW_USEDEFAULT = -0x80000000;
const WS_OVERLAPPEDWINDOW = 0x00cf0000;
const WS_CHILD = 0x40000000;
const WS_VISIBLE = 0x10000000;
const WS_CLIPCHILDREN = 0x02000000;
const WS_THICKFRAME = 0x00040000;
const WS_MAXIMIZEBOX = 0x00010000;

const SW_HIDE = 0;
const SW_SHOWNOACTIVATE = 4;
const SW_SHOW = 5;

const WM_NCLBUTTONDOWN = 0x00a1;
const WM_NCCALCSIZE = 0x0083;
const WM_DPICHANGED = 0x02e0;
/** SWP_NOZORDER | SWP_NOACTIVATE. */
const SWP_PLACE = 0x0004 | 0x0010;
const HTCAPTION = 2;
/** NCCALCSIZE_PARAMS.rgrc[0]: the proposed window rect in, the client rect out. */
const RECT_SIZE = 16;
/** SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED. */
const SWP_FRAME_CHANGED_ONLY = 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020;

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

/** Per-window lifecycle handlers, shared by reference with the registry. */
interface NativeWindowHandlers {
  /** True once the committed-close path has run, so teardown fires once. */
  closed: boolean;
  /** Preventable close: return `true` to veto (the window stays open). */
  onClose?: () => boolean;
  /** Fired once, before the window is hidden or destroyed. */
  onClosed?: () => void;
  readonly events: Map<WindowEventType, () => void>;
  /** Refits the hosted view; runs before the `resize` event. */
  resizeHook?: (width: number, height: number) => void;
  /** The client size the view was last fitted to. */
  viewWidth: number;
  viewHeight: number;
  /** Minimum outer size in DIPs; 0 leaves the system default. */
  minWidth: number;
  minHeight: number;
  /** setWindowRect is moving the window at a size it computed for the target monitor. */
  placing: boolean;
  /** The window's scale changed (WM_DPICHANGED), after it took its new size. */
  dpiChanged?: () => void;
  /** Menu-bar command sink: fired by the frame proc with the chosen `WM_COMMAND` id. */
  menuCommand?: (commandId: number) => void;
  /** The child that takes the frame's keyboard focus (the WKView's HWND); 0 for none. */
  focusTarget?: () => bigint;
  /** `frame: false`: the client area is the whole window (WM_NCCALCSIZE). */
  frameless: boolean;
  /** The current menu-bar HMENU (owned by this window; destroyed when replaced/closed). */
  menuBar?: bigint;
  /** Whether the committed close destroys the window (false = hide; see commitClose). */
  destroyOnClose: boolean;
  /** Last-observed state for the pump's change detection (see {@link pollWindows}). */
  x: number;
  y: number;
  width: number;
  height: number;
  focused: boolean;
  maximized: boolean;
  minimized: boolean;
}

const newHandlers = (destroyOnClose: boolean): NativeWindowHandlers => ({
  closed: false,
  events: new Map(),
  frameless: false,
  minWidth: 0,
  minHeight: 0,
  placing: false,
  viewWidth: 0,
  viewHeight: 0,
  x: 0,
  y: 0,
  width: 0,
  height: 0,
  focused: false,
  maximized: false,
  minimized: false,
  destroyOnClose,
});

const windowRegistry = new Map<bigint, NativeWindowHandlers>();

/** Fit the hosted view to a client size once per change: WM_SIZE and the poll both ask. */
const refitView = (h: NativeWindowHandlers, width: number, height: number): void => {
  if (width !== h.viewWidth || height !== h.viewHeight) {
    h.viewWidth = width;
    h.viewHeight = height;
    h.resizeHook?.(width, height);
  }
};

/** Frame-proc messages handled here; `false` falls through to `DefWindowProcW`. */
const handleFrameMessage = (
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
      loadUser32().symbols.SetWindowPos(hwnd, 0n, left, top, right - left, bottom - top, SWP_PLACE);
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

/** Consult the veto, then commit; a no-op once closed. A throwing veto does not veto. */
const requestClose = (hwnd: bigint, handlers: NativeWindowHandlers): void => {
  if (handlers.closed) {
    return;
  }
  let vetoed = false;
  try {
    vetoed = handlers.onClose?.() === true;
  } catch (error) {
    reportCallbackError(error);
  }
  if (!vetoed) {
    commitClose(hwnd, handlers);
  }
};

/** Run the committed close once: onClosed quiesces the view, then the window hides or goes. */
const commitClose = (hwnd: bigint, handlers: NativeWindowHandlers): void => {
  if (handlers.closed) {
    return;
  }
  handlers.closed = true;
  if (handlers.menuBar !== undefined && handlers.menuBar !== 0n) {
    const user32 = loadUser32().symbols;
    user32.SetMenu(hwnd, 0n);
    user32.DestroyMenu(handlers.menuBar);
    delete handlers.menuBar;
  }
  try {
    handlers.onClosed?.();
  } finally {
    if (handlers.destroyOnClose) {
      loadUser32().symbols.DestroyWindow(hwnd);
    } else {
      // Never DestroyWindow a live WebKit host: its teardown crashes through bun:ffi (D043).
      loadUser32().symbols.ShowWindow(hwnd, SW_HIDE);
    }
    windowRegistry.delete(hwnd);
  }
};

/** Fire the changed lifecycle events of every live window; `show`/`hide` fire from the window. */
export const pollWindows = (): void => {
  // ponytail: polled per tick, so a modal move/size loop defers 'move'/'resize' to mouse-up (the view refits live on WM_SIZE); upgrade = emit them from WM_SIZE/WM_MOVE
  if (windowRegistry.size === 0) {
    return;
  }
  const user32 = loadUser32();
  const foreground = user32.symbols.GetForegroundWindow();
  for (const [hwnd, h] of windowRegistry) {
    if (h.closed) {
      continue;
    }
    const minimized = user32.symbols.IsIconic(hwnd) !== 0;
    // An iconic window is never zoomed, whatever it restores to (S09-M01).
    const zoomed = !minimized && user32.symbols.IsZoomed(hwnd) !== 0;
    const showEvents = showStateEvents(h, minimized, zoomed);
    h.minimized = minimized;
    h.maximized = minimized ? h.maximized : zoomed;
    for (const type of showEvents) {
      h.events.get(type)?.();
    }
    // An iconic window's client rect is 0x0: never size the view (or fire resize) from it.
    if (!minimized && !h.closed) {
      user32.symbols.GetClientRect(hwnd, RECT);
      const width = rectAt(2);
      const height = rectAt(3);
      if (width !== h.width || height !== h.height) {
        h.width = width;
        h.height = height;
        refitView(h, width, height);
        h.events.get('resize')?.();
      }
      user32.symbols.GetWindowRect(hwnd, RECT);
      const x = rectAt(0);
      const y = rectAt(1);
      if (x !== h.x || y !== h.y) {
        h.x = x;
        h.y = y;
        h.events.get('move')?.();
      }
    }
    const focused = foreground === hwnd;
    if (focused !== h.focused) {
      h.focused = focused;
      h.events.get(focused ? 'focus' : 'blur')?.();
    }
  }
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

export interface NativeWin32WindowOptions {
  readonly title: string;
  readonly width: number;
  readonly height: number;
  readonly show: boolean;
  readonly resizable?: boolean;
  readonly frame?: boolean;
  /** Default true; `false` hides on close instead, as a WebKit host requires (D043). */
  readonly destroyOnClose?: boolean;
}

/** A top-level frame window; a WebKit view goes in its {@link createNativeChildHost} child. */
export class NativeWin32Window {
  readonly #hwnd: bigint;
  readonly #handlers: NativeWindowHandlers;
  #menuBarHidden = false;

  constructor(options: NativeWin32WindowOptions) {
    this.#handlers = newHandlers(options.destroyOnClose ?? true);
    ensureOleInitialized();
    const hInstance = ensureFrameWindowClass();
    const hwnd = loadUser32().symbols.CreateWindowExW(
      0,
      wstr(FRAME_WINDOW_CLASS_NAME),
      wstr(options.title),
      computeStyle(options.resizable),
      CW_USEDEFAULT,
      0,
      options.width,
      options.height,
      0n,
      0n,
      hInstance,
      null,
    );
    if (hwnd === 0n) {
      throw new FFIError('CreateWindowExW returned NULL');
    }
    this.#hwnd = hwnd;
    this.#handlers.frameless = options.frame === false;
    windowRegistry.set(hwnd, this.#handlers);
    if (this.#handlers.frameless) {
      // CreateWindowExW sized the frame before the registry knew it: recompute it now.
      loadUser32().symbols.SetWindowPos(hwnd, 0n, 0, 0, 0, 0, SWP_FRAME_CHANGED_ONLY);
    }
    this.#captureInitialState();
    if (options.show) {
      this.show();
    }
  }

  /** Seed the tracked state so the first {@link pollWindows} sees no spurious change. */
  #captureInitialState(): void {
    const user32 = loadUser32();
    user32.symbols.GetClientRect(this.#hwnd, RECT);
    this.#handlers.width = rectAt(2);
    this.#handlers.height = rectAt(3);
    // The view is created at this client size (windows-backend.ts).
    this.#handlers.viewWidth = this.#handlers.width;
    this.#handlers.viewHeight = this.#handlers.height;
    user32.symbols.GetWindowRect(this.#hwnd, RECT);
    this.#handlers.x = rectAt(0);
    this.#handlers.y = rectAt(1);
    this.#handlers.maximized = user32.symbols.IsZoomed(this.#hwnd) !== 0;
    this.#handlers.minimized = user32.symbols.IsIconic(this.#hwnd) !== 0;
  }

  hwnd(): bigint {
    return this.#hwnd;
  }

  onClose(callback: () => boolean): void {
    this.#handlers.onClose = callback;
  }

  onClosed(callback: () => void): void {
    this.#handlers.onClosed = callback;
  }

  /** Register a non-preventable lifecycle handler (fired by the pump poll). */
  onWindowEvent(type: WindowEventType, callback: () => void): void {
    this.#handlers.events.set(type, callback);
  }

  /** Fire a lifecycle event the poll does not observe. */
  emit(type: WindowEventType): void {
    this.#handlers.events.get(type)?.();
  }

  /** In DIPs, enforced through `WM_GETMINMAXINFO`; 0 leaves that dimension unconstrained. */
  setMinimumSize(width: number, height: number): void {
    this.#handlers.minWidth = width;
    this.#handlers.minHeight = height;
  }

  /** Move or size the window in pixels (SetWindowPos `flags`), keeping that size across a DPI change. */
  setWindowRect(rect: Rect, flags: number): void {
    this.#handlers.placing = true;
    try {
      loadUser32().symbols.SetWindowPos(
        this.#hwnd,
        0n,
        rect.x,
        rect.y,
        rect.width,
        rect.height,
        flags,
      );
    } finally {
      this.#handlers.placing = false;
    }
  }

  /** Called after the window moved to a monitor of another scale and took its new size. */
  onDpiChanged(callback: () => void): void {
    this.#handlers.dpiChanged = callback;
  }

  setResizeHook(hook: (width: number, height: number) => void): void {
    this.#handlers.resizeHook = hook;
  }

  /** Register the handler the frame proc fires for a menu-bar `WM_COMMAND`. */
  onMenuCommand(handler: (commandId: number) => void): void {
    this.#handlers.menuCommand = handler;
  }

  /** The child that takes the keyboard focus whenever the frame gets it. */
  setFocusTarget(target: () => bigint): void {
    this.#handlers.focusTarget = target;
  }

  /** Activate the window and put the keyboard focus in its focus target. */
  focus(): void {
    const user32 = loadUser32().symbols;
    user32.SetForegroundWindow(this.#hwnd);
    // An already active frame gets no WM_SETFOCUS from that.
    const target = this.#handlers.focusTarget?.() ?? 0n;
    if (target !== 0n && user32.GetForegroundWindow() === this.#hwnd) {
      user32.SetFocus(target);
    }
  }

  /** Hand a frameless title-bar drag to the system move loop (D045); the view holds the capture. */
  startWindowDrag(): void {
    this.startSystemLoop(HTCAPTION);
  }

  /**
   * Hand a press to the system loop that a caption (`HTCAPTION`, a move) or a border (its
   * `HT*` code, a resize) starts: snap, shake and the size cursor are the system's own.
   */
  startSystemLoop(hitTest: number): void {
    const user32 = loadUser32().symbols;
    const cursor = new Int32Array(2);
    user32.GetCursorPos(cursor);
    user32.ReleaseCapture();
    // lParam is the press's screen point (POINTS), where the loop starts from.
    const x = BigInt((cursor[0] ?? 0) & 0xffff);
    const y = BigInt((cursor[1] ?? 0) & 0xffff);
    user32.SendMessageW(this.#hwnd, WM_NCLBUTTONDOWN, BigInt(hitTest), (y << 16n) | x);
  }

  /** Attach an HMENU bar, or `null` to remove it; owned from here, destroyed when replaced or closed. */
  setMenuBar(menuBar: bigint | null): void {
    const previous = this.#handlers.menuBar;
    if (menuBar === null) {
      delete this.#handlers.menuBar;
    } else {
      this.#handlers.menuBar = menuBar;
    }
    this.#attachMenuBar();
    if (previous !== undefined && previous !== 0n && previous !== menuBar) {
      loadUser32().symbols.DestroyMenu(previous);
    }
  }

  /** A hidden bar is detached but still owned here, so showing it again needs no rebuild. */
  setMenuBarVisible(visible: boolean): void {
    this.#menuBarHidden = !visible;
    this.#attachMenuBar();
  }

  #attachMenuBar(): void {
    const user32 = loadUser32().symbols;
    user32.SetMenu(this.#hwnd, this.#menuBarHidden ? 0n : (this.#handlers.menuBar ?? 0n));
    user32.DrawMenuBar(this.#hwnd);
    // The bar resizes the client area, not the window: refit the view without a 'resize'.
    if (user32.IsIconic(this.#hwnd) === 0) {
      const { width, height } = this.getClientSize();
      this.#handlers.width = width;
      this.#handlers.height = height;
      refitView(this.#handlers, width, height);
    }
  }

  setTitle(title: string): void {
    loadUser32().symbols.SetWindowTextW(this.#hwnd, wstr(title));
  }

  /** The content (client) area size in physical pixels. */
  getClientSize(): { width: number; height: number } {
    loadUser32().symbols.GetClientRect(this.#hwnd, RECT);
    const width = rectAt(2);
    return { width, height: rectAt(3) };
  }

  /** Outer bounds in screen pixels; while minimized, the restored rect (Electron on Windows). */
  getBounds(): Rect {
    const user32 = loadUser32().symbols;
    if (user32.IsIconic(this.#hwnd) !== 0) {
      const placement = new Uint8Array(WINDOWPLACEMENT_SIZE);
      new DataView(placement.buffer).setUint32(0, WINDOWPLACEMENT_SIZE, true);
      user32.GetWindowPlacement(this.#hwnd, placement);
      // rcNormalPosition is in workspace coords, offset by a top- or left-docked taskbar.
      const restored = readRect(ptr(placement), RC_NORMAL_POSITION_OFFSET);
      const { bounds, workArea } = monitorRectsForWindow(this.#hwnd);
      return {
        ...restored,
        x: restored.x + workArea.x - bounds.x,
        y: restored.y + workArea.y - bounds.y,
      };
    }
    user32.GetWindowRect(this.#hwnd, RECT);
    const [left = 0, top = 0, right = 0, bottom = 0] = RECT;
    return { x: left, y: top, width: right - left, height: bottom - top };
  }

  show(): void {
    const user32 = loadUser32().symbols;
    // A dev respawn must not take focus from the editor.
    const mode = isDevRestart() ? SW_SHOWNOACTIVATE : SW_SHOW;
    user32.ShowWindow(this.#hwnd, mode);
    // The process's FIRST ShowWindow can be overridden by the launcher's
    // STARTUPINFO.wShowWindow (e.g. a hidden child process), leaving the window
    // hidden; a second call always honors SW_SHOW.
    if (user32.IsWindowVisible(this.#hwnd) === 0) {
      user32.ShowWindow(this.#hwnd, mode);
    }
    this.emit('show');
  }

  hide(): void {
    loadUser32().symbols.ShowWindow(this.#hwnd, SW_HIDE);
    this.emit('hide');
  }

  /** Shown and not minimized (Electron's Windows semantics). */
  isVisible(): boolean {
    const user32 = loadUser32().symbols;
    return user32.IsWindowVisible(this.#hwnd) !== 0 && user32.IsIconic(this.#hwnd) === 0;
  }

  /** Preventable close: consults the veto, then commits (the same path as `WM_CLOSE`). */
  close(): void {
    requestClose(this.#hwnd, this.#handlers);
  }

  /** Force-close, bypassing the veto. Idempotent. */
  destroy(): void {
    commitClose(this.#hwnd, this.#handlers);
  }
}
