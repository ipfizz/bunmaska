import type { Pointer } from 'bun:ffi';
import { CooperativePump } from '../../run-loop';
import type {
  NativeApplication,
  NativeWebContents,
  NativeWindow,
  NativeWindowOptions,
  Rect,
  WindowEventType,
} from '../native';
import { Listeners, ReadyLatch } from '../seam-state';
import { loadUser32 } from './win32-ffi';
import { type AppMenuWindow, windowsMenuRealizer } from './windows-menu';
import { ensureOleInitialized, NativeWin32Window, pollWindows } from './windows-native-window';
import { windowOpFor } from './windows-frameless';
import { createWindowsDrain } from './windows-run-loop';
import {
  centerIn,
  dipRectOf,
  monitorRectsForWindow,
  physicalRectOf,
  scaleAt,
  windowScale,
} from './windows-screen';
import { setUserDataPath } from './windows-data-store';
import { setAppUserModelId } from './windows-shell';
import { WindowsWebContents } from './windows-web-contents';

const SW_MAXIMIZE = 3;
const SW_MINIMIZE = 6;
const SW_RESTORE = 9;

const SWP_NOSIZE = 0x0001;
const SWP_NOMOVE = 0x0002;
const SWP_NOZORDER = 0x0004;
const SWP_NOACTIVATE = 0x0010;
const SWP_FRAMECHANGED = 0x0020;
/** A style swap's repositioning; without SWP_NOACTIVATE it would raise and focus the window. */
const FULLSCREEN_SWP = SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED;
/** `hWndInsertAfter` sentinels for {@link NativeWindow.setAlwaysOnTop}. */
const HWND_TOPMOST = 0xffffffffffffffffn; // (HWND)-1
const HWND_NOTOPMOST = 0xfffffffffffffffen; // (HWND)-2

const GWL_STYLE = -16;
const GWL_EXSTYLE = -20;
const WS_EX_LAYERED = 0x00080000n;
const LWA_ALPHA = 0x02;
const WS_POPUP = 0x80000000;
const WS_VISIBLE = 0x10000000;
const WS_CLIPCHILDREN = 0x02000000;
const WS_THICKFRAME = 0x00040000n;
const WS_MAXIMIZEBOX = 0x00010000n;
const STYLE_RESIZABLE = WS_THICKFRAME | WS_MAXIMIZEBOX;

const TPM_RETURNCMD = 0x0100;
const TPM_RIGHTBUTTON = 0x0002;

/** `style` with the `WS_VISIBLE` bit of `current`: a style swap must never show or hide. */
const keepVisibility = (style: bigint, current: bigint): bigint =>
  (style & ~BigInt(WS_VISIBLE)) | (current & BigInt(WS_VISIBLE));

/** Windows {@link NativeWindow}: a top-level window hosting a WinCairo `WKView`. */
class WindowsWindow implements NativeWindow {
  readonly #native: NativeWin32Window;
  readonly #webContents: WindowsWebContents;
  readonly #appMenuTarget: AppMenuWindow;
  readonly #closedListeners = new Listeners<void>();
  #title: string;
  #fullscreen = false;
  #savedStyle = 0n;
  #savedBounds: Rect = { x: 0, y: 0, width: 0, height: 0 };

  /** `popupConfiguration` is the one WebKit passed for a window.open popup. */
  constructor(options: NativeWindowOptions, popupConfiguration?: Pointer) {
    this.#title = options.title;
    // Sizes cross the seam in DIPs (Electron's unit) and are pixels below it. A new window opens
    // on the primary monitor, whose top-left is (0, 0).
    const scale = scaleAt({ x: 0, y: 0, width: 0, height: 0 });
    this.#native = new NativeWin32Window({
      title: options.title,
      width: Math.round(options.width * scale),
      height: Math.round(options.height * scale),
      show: false,
      // A WebKit host hides on close, never destroys (D043).
      destroyOnClose: false,
      ...(options.resizable !== undefined ? { resizable: options.resizable } : {}),
      ...(options.frame !== undefined ? { frame: options.frame } : {}),
    });
    // options.width/height are the OUTER size (Electron); a view that size is clipped by
    // the frame, and the poll only refits on a change, so start at the client size.
    const client = this.#native.getClientSize();
    this.#webContents = new WindowsWebContents(
      this.#native.hwnd(),
      client.width,
      client.height,
      options.preloadScript,
      options.frame,
      options.protocol,
      popupConfiguration,
    );
    this.#native.setResizeHook((width, height) => this.#webContents.resize(width, height));
    this.#native.setFocusTarget(() => this.#webContents.viewWindow());
    const followScale = (): void => this.#webContents.setDeviceScale(windowScale(this.#hwnd()));
    this.#native.onDpiChanged(followScale);
    followScale();
    if (windowScale(this.#hwnd()) !== scale) {
      this.setSize(options.width, options.height); // it opened on a monitor of another scale
    }
    this.#webContents.setPopupWindowFactory((popupOptions, configuration) => {
      const popup = new WindowsWindow(popupOptions, configuration);
      return { window: popup, contents: popup.#webContents };
    });
    // A request like the title bar's, a tick later: never close inside WebKit's own callback.
    this.#webContents.onCloseRequest(() => setTimeout(() => this.close(), 0));
    this.#appMenuTarget = {
      setMenuBar: (bar) => this.#native.setMenuBar(bar),
      performWindowAction: (action) => {
        if (action === 'togglefullscreen') {
          this.setFullScreen(!this.#fullscreen);
        } else {
          this.#handleWindowOp(action === 'zoom' ? 'toggleMaximize' : action);
        }
      },
    };
    this.#native.onMenuCommand((commandId) =>
      windowsMenuRealizer.dispatchMenuCommand(commandId, this.#appMenuTarget),
    );
    // Electron draws no menu bar in a frameless window; popup menus still reach its roles.
    if (options.frame !== false) {
      windowsMenuRealizer.registerAppMenuWindow(this.#appMenuTarget);
    }
    this.#webContents.onWindowOp((json) => this.#runPageWindowOp(json));
    this.#native.onClosed(() => {
      windowsMenuRealizer.unregisterAppMenuWindow(this.#appMenuTarget);
      try {
        this.#webContents.dispose();
      } finally {
        this.#closedListeners.emit();
      }
    });
    // Electron's default placement; CW_USEDEFAULT cascades, and the api moves it to x/y after.
    this.center();
    if (options.fullscreen === true) {
      this.setFullScreen(true);
    }
    if (options.show) {
      this.show();
    }
  }

  get webContents(): NativeWebContents {
    return this.#webContents;
  }

  #hwnd(): bigint {
    return this.#native.hwnd();
  }

  setTitle(title: string): void {
    this.#title = title;
    this.#native.setTitle(title);
  }

  getTitle(): string {
    return this.#title;
  }

  setSize(width: number, height: number): void {
    const scale = scaleAt(this.#native.getBounds());
    this.#native.setWindowRect(
      { x: 0, y: 0, width: Math.round(width * scale), height: Math.round(height * scale) },
      SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
    );
  }

  /** A move to a monitor of another scale takes the size Windows suggests, keeping its DIP size. */
  setPosition(x: number, y: number): void {
    const { width, height } = this.getBounds();
    const { x: left, y: top } = physicalRectOf({ x, y, width, height });
    loadUser32().symbols.SetWindowPos(
      this.#hwnd(),
      0n,
      left,
      top,
      0,
      0,
      SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
    );
  }

  setBounds(bounds: Rect): void {
    this.#native.setWindowRect(physicalRectOf(bounds), SWP_NOZORDER | SWP_NOACTIVATE);
  }

  getBounds(): Rect {
    return dipRectOf(this.#native.getBounds());
  }

  setResizable(resizable: boolean): void {
    const user32 = loadUser32().symbols;
    const hwnd = this.#hwnd();
    const style = user32.GetWindowLongPtrW(hwnd, GWL_STYLE);
    const next = resizable ? style | STYLE_RESIZABLE : style & ~STYLE_RESIZABLE;
    user32.SetWindowLongPtrW(hwnd, GWL_STYLE, next);
    user32.SetWindowPos(
      hwnd,
      0n,
      0,
      0,
      0,
      0,
      SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_FRAMECHANGED,
    );
  }

  setOpacity(opacity: number): void {
    const user32 = loadUser32().symbols;
    const hwnd = this.#hwnd();
    const exStyle = user32.GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
    user32.SetWindowLongPtrW(hwnd, GWL_EXSTYLE, exStyle | WS_EX_LAYERED);
    const alpha = Math.max(0, Math.min(255, Math.round(opacity * 255)));
    user32.SetLayeredWindowAttributes(hwnd, 0, alpha, LWA_ALPHA);
  }

  setMinimumSize(width: number, height: number): void {
    this.#native.setMinimumSize(width, height);
  }

  center(): void {
    const { width, height } = this.#native.getBounds();
    const { x, y } = centerIn(monitorRectsForWindow(this.#hwnd()).workArea, width, height);
    const flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE;
    loadUser32().symbols.SetWindowPos(this.#hwnd(), 0n, x, y, 0, 0, flags);
  }

  show(): void {
    this.#native.show();
  }

  hide(): void {
    this.#native.hide();
  }

  isVisible(): boolean {
    return this.#native.isVisible();
  }

  focus(): void {
    this.#native.focus();
  }

  isFocused(): boolean {
    return loadUser32().symbols.GetForegroundWindow() === this.#hwnd();
  }

  minimize(): void {
    loadUser32().symbols.ShowWindow(this.#hwnd(), SW_MINIMIZE);
  }

  maximize(): void {
    loadUser32().symbols.ShowWindow(this.#hwnd(), SW_MAXIMIZE);
  }

  /** SW_RESTORE would also show and activate a window that is not maximized. */
  unmaximize(): void {
    if (this.isMaximized()) {
      loadUser32().symbols.ShowWindow(this.#hwnd(), SW_RESTORE);
    }
  }

  isMaximized(): boolean {
    return loadUser32().symbols.IsZoomed(this.#hwnd()) !== 0;
  }

  isMinimized(): boolean {
    return loadUser32().symbols.IsIconic(this.#hwnd()) !== 0;
  }

  restore(): void {
    loadUser32().symbols.ShowWindow(this.#hwnd(), SW_RESTORE);
  }

  setFullScreen(flag: boolean): void {
    const user32 = loadUser32().symbols;
    const hwnd = this.#hwnd();
    if (flag && !this.#fullscreen) {
      this.#fullscreen = true;
      this.#savedStyle = user32.GetWindowLongPtrW(hwnd, GWL_STYLE);
      this.#savedBounds = this.#native.getBounds();
      const m = monitorRectsForWindow(hwnd).bounds;
      const fullscreenStyle = BigInt((WS_POPUP | WS_CLIPCHILDREN) >>> 0);
      user32.SetWindowLongPtrW(hwnd, GWL_STYLE, keepVisibility(fullscreenStyle, this.#savedStyle));
      user32.SetWindowPos(hwnd, 0n, m.x, m.y, m.width, m.height, FULLSCREEN_SWP);
    } else if (!flag && this.#fullscreen) {
      this.#fullscreen = false;
      const current = user32.GetWindowLongPtrW(hwnd, GWL_STYLE);
      user32.SetWindowLongPtrW(hwnd, GWL_STYLE, keepVisibility(this.#savedStyle, current));
      const b = this.#savedBounds;
      user32.SetWindowPos(hwnd, 0n, b.x, b.y, b.width, b.height, FULLSCREEN_SWP);
    }
  }

  isFullScreen(): boolean {
    return this.#fullscreen;
  }

  setAlwaysOnTop(flag: boolean): void {
    loadUser32().symbols.SetWindowPos(
      this.#hwnd(),
      flag ? HWND_TOPMOST : HWND_NOTOPMOST,
      0,
      0,
      0,
      0,
      SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
    );
  }

  /** A frameless page's press or control, answered as Windows' own caption and border would. */
  #runPageWindowOp(json: string): void {
    const style = loadUser32().symbols.GetWindowLongPtrW(this.#hwnd(), GWL_STYLE);
    const op = windowOpFor(json, {
      canResize: !this.#fullscreen && !this.isMaximized() && (style & WS_THICKFRAME) !== 0n,
      canMaximize: !this.#fullscreen && (style & WS_MAXIMIZEBOX) !== 0n,
    });
    if (op?.kind === 'resize') {
      this.#native.startSystemLoop(op.hitTest);
    } else if (op !== undefined) {
      this.#handleWindowOp(op.kind);
    }
  }

  /** Apply a window op from the page or a menu role. */
  #handleWindowOp(op: string): void {
    switch (op) {
      case 'drag':
        this.#native.startWindowDrag();
        break;
      case 'minimize':
        this.minimize();
        break;
      case 'maximize':
        this.maximize();
        break;
      case 'unmaximize':
        this.unmaximize();
        break;
      case 'toggleMaximize':
        if (this.isMaximized()) {
          this.unmaximize();
        } else {
          this.maximize();
        }
        break;
      case 'close':
        this.close();
        break;
    }
  }

  close(): void {
    this.#native.close();
  }

  destroy(): void {
    this.#native.destroy();
  }

  onClosed(callback: () => void): void {
    this.#closedListeners.add(callback);
  }

  onClose(callback: () => boolean): void {
    this.#native.onClose(callback);
  }

  onWindowEvent(type: WindowEventType, callback: () => void): void {
    this.#native.onWindowEvent(type, callback);
  }

  popupMenu(menuHandle: bigint, x: number, y: number): void {
    const user32 = loadUser32().symbols;
    const hwnd = this.#hwnd();
    // The content-relative DIP point, in client pixels, to screen pixels (in/out POINT).
    const scale = windowScale(hwnd);
    const point = new Int32Array([Math.round(x * scale), Math.round(y * scale)]);
    user32.ClientToScreen(hwnd, point);
    // Modal: Bun stalls until the menu closes. Returns the command id (0 = dismissed);
    // the realized HMENU is ours to destroy.
    const command = user32.TrackPopupMenu(
      menuHandle,
      TPM_RETURNCMD | TPM_RIGHTBUTTON,
      point[0] ?? 0,
      point[1] ?? 0,
      0,
      hwnd,
      null,
    );
    if (command !== 0) {
      windowsMenuRealizer.dispatchMenuCommand(command, this.#appMenuTarget);
    }
    user32.DestroyMenu(menuHandle);
  }

  closePopupMenu(): void {
    // Only reachable from a native callback while a menu tracks: its modal loop stalls Bun timers.
    loadUser32().symbols.EndMenu();
  }

  setMenuBarVisible(visible: boolean): void {
    this.#native.setMenuBarVisible(visible);
  }
}

/** Windows {@link NativeApplication}: drives the cooperative pump. */
export class WindowsApplication implements NativeApplication {
  #pump: CooperativePump | undefined;
  #started = false;
  readonly #ready = new ReadyLatch();

  start(): void {
    if (this.#started) {
      return;
    }
    ensureOleInitialized();
    this.#started = true;
    const drainMessages = createWindowsDrain();
    // ponytail: fixed 16ms poll wakes an idle app ~60x/s; upgrade = MsgWaitForMultipleObjectsEx with AdaptiveBlockingPump backoff (D047)
    this.#pump = new CooperativePump(() => {
      drainMessages();
      pollWindows();
    });
    this.#pump.start();
    this.#ready.markReady();
  }

  onReady(callback: () => void): void {
    this.#ready.onReady(callback);
  }

  createWindow(options: NativeWindowOptions): NativeWindow {
    return new WindowsWindow(options);
  }

  setAppUserModelId(id: string): void {
    setAppUserModelId(id);
  }

  setUserDataPath(path: string): void {
    setUserDataPath(path);
  }

  /** WebCore's frozen Windows default (UserAgentWin.cpp), with no application name appended. */
  defaultUserAgent(): string {
    return 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  }

  quit(): void {
    if (!this.#started) {
      return;
    }
    this.#pump?.stop();
    this.#pump = undefined;
    this.#started = false;
  }
}

export const createWindowsApplication = (): NativeApplication => new WindowsApplication();
