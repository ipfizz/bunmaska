import { EventEmitter } from 'node:events';
import { makeCancelableEvent } from '../../common/cancelable-event';
import type { NativeWindow, WindowEventType } from '../platform/native';
import { ensureNativeStarted } from '../bootstrap';
import { warnInert } from '../member-shims';
import { engineUserAgent, nativeApp } from '../native-app';
import type { Rect } from '../platform/native';
import { app } from './app';
import { isAppQuitting, setAppWindowCloser } from './app-lifecycle';
import { installDevReload, restoredDevBounds, trackDevBounds } from './browser-window-dev';
import {
  applyCreationOptions,
  type BrowserWindowOptions,
  refuseUnsupportedOptions,
  warnReplacedPreferences,
} from './browser-window-options';
import { installWindowResolver, type Menu, type PopupTarget } from './menu';
import { loadPreloadScript } from './preload';
import { dispatchProtocolRequest, protocol } from './protocol';
import { session } from './session';
import {
  type LoadFileOptions,
  markWebContentsDestroyed,
  objectDestroyedError,
  WebContents,
} from './web-contents';
import type { NativeImage } from './native-image';
import { WindowMenuBar } from './window-menu-bar';
import { installChildWindowOpener } from './window-open';

const DEFAULT_WIDTH = 800;
const DEFAULT_HEIGHT = 600;
const DEFAULT_TITLE = 'Bunmaska';

/** Non-preventable, re-emitted verbatim from the seam. */
const WINDOW_EVENT_TYPES: readonly WindowEventType[] = [
  'focus',
  'blur',
  'show',
  'hide',
  'resize',
  'move',
  'maximize',
  'unmaximize',
  'minimize',
  'restore',
];

const registry = new Map<number, BrowserWindow>();
const popupTargets = new WeakMap<BrowserWindow, PopupTarget>();
let nextId = 1;

/** @internal */
export const resetWindowRegistryForTesting = (): void => {
  registry.clear();
  nextId = 1;
};

/** Electron's `BrowserWindow`; content methods delegate to {@link WebContents} (D023, D025). */
export class BrowserWindow extends EventEmitter {
  /** Process-unique and never reused within a run. */
  readonly id: number;
  readonly webContents: WebContents;
  readonly #window: NativeWindow;
  readonly #menuBar: WindowMenuBar;
  #destroyed = false;
  #resizable: boolean;
  #opacity = 1;
  #minWidth = 0;
  #minHeight = 0;

  constructor(options: BrowserWindowOptions = {}) {
    super();
    refuseUnsupportedOptions(options);
    warnReplacedPreferences(options);
    ensureNativeStarted();
    installDevReload(() => BrowserWindow.getAllWindows());
    this.id = nextId;
    nextId += 1;

    this.#resizable = options.resizable ?? true;
    const devBounds = restoredDevBounds(this.id);
    if (devBounds !== undefined) {
      options = { ...options, width: devBounds.width, height: devBounds.height };
    }
    const preloadScript = loadPreloadScript(options.webPreferences?.preload);
    const schemes = protocol.getRegisteredSchemes();
    this.#window = nativeApp().createWindow({
      width: options.width ?? DEFAULT_WIDTH,
      height: options.height ?? DEFAULT_HEIGHT,
      title: options.title ?? DEFAULT_TITLE,
      show: false,
      ...(preloadScript !== undefined ? { preloadScript } : {}),
      ...(schemes.length > 0 ? { protocol: { schemes, dispatch: dispatchProtocolRequest } } : {}),
      ...(options.resizable !== undefined ? { resizable: options.resizable } : {}),
      ...(options.frame !== undefined ? { frame: options.frame } : {}),
      ...(options.fullscreen !== undefined ? { fullscreen: options.fullscreen } : {}),
    });
    this.#menuBar = new WindowMenuBar(() => this.#native, options.autoHideMenuBar ?? false);
    // Before WebContents subscribes: Electron's ready-to-show (first layout) leads did-finish-load.
    let readyToShow = false;
    this.#window.webContents.onNavigation((event) => {
      if (event.type === 'did-finish-load' && !readyToShow && !this.#destroyed) {
        readyToShow = true;
        this.emit('ready-to-show');
      }
    });
    this.webContents = new WebContents(this.#native.webContents);
    popupTargets.set(this, {
      popupMenu: (handle, x, y) => this.#native.popupMenu(handle, x, y),
      closePopupMenu: () => this.#native.closePopupMenu(),
    });
    // Only an app's own user agent: pinning the engine's would freeze it across WebKit updates.
    const userAgent = session.defaultSession.getUserAgent();
    if (userAgent !== engineUserAgent()) {
      this.webContents.setUserAgent(userAgent);
    }
    app.emit('web-contents-created', makeCancelableEvent(), this.webContents);

    this.#native.onClosed(() => {
      this.#destroyed = true;
      markWebContentsDestroyed(this.webContents);
      registry.delete(this.id);
      try {
        this.emit('closed');
      } finally {
        this.#emitWindowAllClosedIfLast();
      }
    });
    // Returning true tells the backend to stay open.
    this.#native.onClose(() => {
      const event = makeCancelableEvent();
      this.emit('close', event);
      return event.defaultPrevented;
    });
    for (const type of WINDOW_EVENT_TYPES) {
      this.#native.onWindowEvent(type, () => {
        if (this.#destroyed) {
          return;
        }
        this.emit(type);
        if (type === 'focus') {
          app.emit('browser-window-focus', makeCancelableEvent(), this);
        } else if (type === 'blur') {
          app.emit('browser-window-blur', makeCancelableEvent(), this);
        }
      });
    }
    applyCreationOptions(this, options);
    if (devBounds !== undefined) {
      this.#native.setPosition(devBounds.x, devBounds.y);
    }
    trackDevBounds(this, () => this.#native.getBounds());
    registry.set(this.id, this);
    app.emit('browser-window-created', makeCancelableEvent(), this);
    // Shown last so the initial `show`/`focus` reach the handlers wired above.
    if (options.show ?? true) {
      this.#native.show();
    }
  }

  get #native(): NativeWindow {
    if (this.#destroyed) {
      throw objectDestroyedError();
    }
    return this.#window;
  }

  /** Electron's default: the last close quits unless `window-all-closed` has a listener. */
  #emitWindowAllClosedIfLast(): void {
    if (registry.size > 0 || isAppQuitting(app)) {
      return;
    }
    if (!app.emit('window-all-closed')) {
      app.quit();
    }
  }

  loadURL(url: string): Promise<void> {
    return this.webContents.loadURL(url);
  }

  loadFile(filePath: string, options?: LoadFileOptions): Promise<void> {
    return this.webContents.loadFile(filePath, options);
  }

  setTitle(title: string): void {
    this.#native.setTitle(title);
  }

  getTitle(): string {
    return this.#native.getTitle();
  }

  setSize(width: number, height: number): void {
    this.#native.setSize(width, height);
  }

  getBounds(): Rect {
    return this.#native.getBounds();
  }

  /** `(x, y)` is the top-left corner, in screen pixels. */
  setPosition(x: number, y: number): void {
    this.#native.setPosition(x, y);
  }

  getPosition(): [number, number] {
    const bounds = this.#native.getBounds();
    return [bounds.x, bounds.y];
  }

  setBounds(bounds: Rect): void {
    this.#native.setBounds(bounds);
  }

  getSize(): [number, number] {
    const bounds = this.#native.getBounds();
    return [bounds.width, bounds.height];
  }

  setResizable(resizable: boolean): void {
    this.#native.setResizable(resizable);
    this.#resizable = resizable;
  }

  isResizable(): boolean {
    return this.#resizable;
  }

  /** Clamped to `[0, 1]`; `1` is fully opaque. */
  setOpacity(opacity: number): void {
    const clamped = Math.min(1, Math.max(0, opacity));
    this.#native.setOpacity(clamped);
    this.#opacity = clamped;
  }

  getOpacity(): number {
    return this.#opacity;
  }

  /** Constrains the CONTENT size, not the frame. */
  setMinimumSize(width: number, height: number): void {
    this.#native.setMinimumSize(width, height);
    this.#minWidth = width;
    this.#minHeight = height;
  }

  /** `[0, 0]` if unset. */
  getMinimumSize(): [number, number] {
    return [this.#minWidth, this.#minHeight];
  }

  /** No-op on Linux (GTK4 has no client-side positioning). */
  center(): void {
    this.#native.center();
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

  minimize(): void {
    this.#native.minimize();
  }

  maximize(): void {
    this.#native.maximize();
  }

  unmaximize(): void {
    this.#native.unmaximize();
  }

  isMaximized(): boolean {
    return this.#native.isMaximized();
  }

  isMinimized(): boolean {
    return this.#native.isMinimized();
  }

  restore(): void {
    this.#native.restore();
  }

  isFocused(): boolean {
    return this.#native.isFocused();
  }

  setFullScreen(flag: boolean): void {
    this.#native.setFullScreen(flag);
  }

  isFullScreen(): boolean {
    return this.#native.isFullScreen();
  }

  setAlwaysOnTop(flag: boolean): void {
    this.#native.setAlwaysOnTop(flag);
  }

  /** Inert, warned once: a window shows the packaged app's icon. */
  setIcon(_icon: string | NativeImage): void {
    warnInert('BrowserWindow.setIcon');
  }

  /** Linux and Windows: this window's menu bar goes for good; macOS has one app-wide bar. */
  removeMenu(): void {
    this.#menuBar.setMenu(null);
  }

  /** `null` is {@link removeMenu}; a menu shows the application menu (no per-window menus). */
  setMenu(menu: Menu | null): void {
    this.#menuBar.setMenu(menu);
  }

  setMenuBarVisibility(visible: boolean): void {
    this.#menuBar.setVisible(visible);
  }

  isMenuBarVisible(): boolean {
    return this.#menuBar.visible;
  }

  /** While set, the bar stays hidden: Alt does not reveal it. */
  setAutoHideMenuBar(hide: boolean): void {
    this.#menuBar.setAutoHide(hide);
  }

  isMenuBarAutoHide(): boolean {
    return this.#menuBar.autoHide;
  }

  isDestroyed(): boolean {
    return this.#destroyed;
  }

  close(): void {
    this.#native.close();
  }

  /** Skips `close` listeners, so they cannot veto. */
  destroy(): void {
    this.#native.destroy();
  }

  /** In creation order. */
  static getAllWindows(): BrowserWindow[] {
    return [...registry.values()];
  }

  static fromId(id: number): BrowserWindow | undefined {
    return registry.get(id);
  }

  static fromWebContents(webContents: WebContents): BrowserWindow | null {
    return BrowserWindow.getAllWindows().find((w) => w.webContents === webContents) ?? null;
  }

  static getFocusedWindow(): BrowserWindow | null {
    return BrowserWindow.getAllWindows().find((w) => w.isFocused()) ?? null;
  }
}

setAppWindowCloser(app, (mode, report) => {
  for (const window of BrowserWindow.getAllWindows()) {
    // A close or closed listener may already have closed a later window of the snapshot.
    if (window.isDestroyed()) {
      continue;
    }
    try {
      if (mode === 'destroy') {
        window.destroy();
      } else {
        window.close();
      }
    } catch (error) {
      report(error);
    }
  }
  return registry.size === 0;
});

// Menu.popup resolves its window through this, so menu.ts never imports this module (a cycle).
installWindowResolver({
  focused: () => {
    const window = BrowserWindow.getFocusedWindow();
    return window === null ? undefined : popupTargets.get(window);
  },
  mostRecent: () => {
    const windows = [...registry.values()];
    const last = windows[windows.length - 1];
    return last === undefined ? undefined : popupTargets.get(last);
  },
  resolve: (window) => (window instanceof BrowserWindow ? popupTargets.get(window) : undefined),
  focusedWindow: () => BrowserWindow.getFocusedWindow() ?? undefined,
});

installChildWindowOpener((url, options) => {
  void new BrowserWindow(options).loadURL(url);
});
