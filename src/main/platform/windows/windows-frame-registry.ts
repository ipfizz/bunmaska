import { reportCallbackError } from '../../../common/report-error';
import type { WindowEventType } from '../native';
import { SW_HIDE } from './win32-constants';
import { loadUser32 } from './win32-ffi';
import { showStateEvents } from './windows-window-state';

// The state of every live frame window, its close path, and the per-tick poll of what the pump
// cannot see (D043: sent-only messages never reach the queue).

/** The poll's RECT out-param; module-level so the GC can never free it under a native write (S09-01). */
const RECT = new Int32Array(4);
const rectAt = (i: number): number => RECT[i] ?? 0;

/** Per-window lifecycle handlers, shared by reference with the registry. */
export interface NativeWindowHandlers {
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

export const newHandlers = (destroyOnClose: boolean): NativeWindowHandlers => ({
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

/** Live frame windows by HWND, read by the frame proc and the poll. */
export const windowRegistry = new Map<bigint, NativeWindowHandlers>();

/** Fit the hosted view to a client size once per change: WM_SIZE and the poll both ask. */
export const refitView = (h: NativeWindowHandlers, width: number, height: number): void => {
  if (width !== h.viewWidth || height !== h.viewHeight) {
    h.viewWidth = width;
    h.viewHeight = height;
    h.resizeHook?.(width, height);
  }
};

/** Consult the veto, then commit; a no-op once closed. A throwing veto does not veto. */
export const requestClose = (hwnd: bigint, handlers: NativeWindowHandlers): void => {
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
export const commitClose = (hwnd: bigint, handlers: NativeWindowHandlers): void => {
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
