import type { Pointer } from 'bun:ffi';
import type {
  NativeWebContents,
  NativeWindow,
  NativeWindowOptions,
  Rect,
  WindowEventType,
} from '../native';
import { Listeners } from '../seam-state';
import { SW_MAXIMIZE, SW_MINIMIZE, SW_RESTORE } from './win32-constants';
import { loadUser32 } from './win32-ffi';
import { windowOpFor } from './windows-frameless';
import { type AppMenuWindow, windowsMenuRealizer } from './windows-menu';
import type { NativeWin32Window } from './windows-native-window';
import { monitorRectsForWindow, windowScale } from './windows-screen';
import { WindowsWebContents } from './windows-web-contents';
import {
  centerFrame,
  createHostFrame,
  getDipBounds,
  setDipBounds,
  setDipPosition,
  setDipSize,
} from './windows-window-geometry';
import {
  FULLSCREEN_STYLE,
  framelessState,
  restyleWindow,
  setResizableStyle,
  setTopmost,
  setWindowOpacity,
  trackPopupMenu,
  windowStyle,
} from './windows-window-ops';

/** Windows {@link NativeWindow}: a top-level window hosting a WinCairo `WKView`. */
export class WindowsWindow implements NativeWindow {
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
    this.#native = createHostFrame(options);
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
    setDipSize(this.#native, width, height);
  }

  setPosition(x: number, y: number): void {
    setDipPosition(this.#native, x, y);
  }

  setBounds(bounds: Rect): void {
    setDipBounds(this.#native, bounds);
  }

  getBounds(): Rect {
    return getDipBounds(this.#native);
  }

  setResizable(resizable: boolean): void {
    setResizableStyle(this.#hwnd(), resizable);
  }

  setOpacity(opacity: number): void {
    setWindowOpacity(this.#hwnd(), opacity);
  }

  setMinimumSize(width: number, height: number): void {
    this.#native.setMinimumSize(width, height);
  }

  center(): void {
    centerFrame(this.#native);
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
    const hwnd = this.#hwnd();
    if (flag && !this.#fullscreen) {
      this.#fullscreen = true;
      this.#savedStyle = windowStyle(hwnd);
      this.#savedBounds = this.#native.getBounds();
      restyleWindow(hwnd, FULLSCREEN_STYLE, monitorRectsForWindow(hwnd).bounds);
    } else if (!flag && this.#fullscreen) {
      this.#fullscreen = false;
      restyleWindow(hwnd, this.#savedStyle, this.#savedBounds);
    }
  }

  isFullScreen(): boolean {
    return this.#fullscreen;
  }

  setAlwaysOnTop(flag: boolean): void {
    setTopmost(this.#hwnd(), flag);
  }

  /** A frameless page's press or control, answered as Windows' own caption and border would. */
  #runPageWindowOp(json: string): void {
    const op = windowOpFor(json, framelessState(this.#hwnd(), this.#fullscreen));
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
        this.#handleWindowOp(this.isMaximized() ? 'unmaximize' : 'maximize');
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

  nativeHandle(): bigint {
    return this.#hwnd();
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
    const command = trackPopupMenu(this.#hwnd(), menuHandle, x, y);
    if (command !== 0) {
      windowsMenuRealizer.dispatchMenuCommand(command, this.#appMenuTarget);
    }
  }

  closePopupMenu(): void {
    // Only reachable from a native callback while a menu tracks: its modal loop stalls Bun timers.
    loadUser32().symbols.EndMenu();
  }

  setMenuBarVisible(visible: boolean): void {
    this.#native.setMenuBarVisible(visible);
  }
}
