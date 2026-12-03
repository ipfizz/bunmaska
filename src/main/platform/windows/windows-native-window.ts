import { ptr } from 'bun:ffi';
import { isDevRestart } from '../../dev-reload';
import type { Rect, WindowEventType } from '../native';
import { readRect, wstr } from './win32';
import {
  HTCAPTION,
  SW_HIDE,
  SW_SHOW,
  SW_SHOWNOACTIVATE,
  SWP_FRAMECHANGED,
  SWP_NOACTIVATE,
  SWP_NOMOVE,
  SWP_NOSIZE,
  SWP_NOZORDER,
  WM_NCLBUTTONDOWN,
} from './win32-constants';
import { loadUser32 } from './win32-ffi';
import {
  commitClose,
  type NativeWindowHandlers,
  newHandlers,
  refitView,
  requestClose,
  windowRegistry,
} from './windows-frame-registry';
import { monitorRectsForWindow } from './windows-screen';
import { createFrameWindow } from './windows-window-classes';

export { pollWindows } from './windows-frame-registry';
export { createNativeChildHost, ensureOleInitialized } from './windows-window-classes';

/** Every RECT out-param; module-level so the GC can never free it under a native write (S09-01). */
const RECT = new Int32Array(4);
const rectAt = (i: number): number => RECT[i] ?? 0;
/** `sizeof(WINDOWPLACEMENT)`: length, flags, showCmd, two POINTs, then rcNormalPosition@28. */
const WINDOWPLACEMENT_SIZE = 44;
const RC_NORMAL_POSITION_OFFSET = 28;
/** Recompute the frame (WM_NCCALCSIZE) and nothing else. */
const SWP_FRAME_CHANGED_ONLY =
  SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED;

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
    const hwnd = createFrameWindow(options.title, options.width, options.height, options.resizable);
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
    // The view is created at this client size (windows-window.ts).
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
