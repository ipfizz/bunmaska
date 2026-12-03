import { EventEmitter } from 'node:events';
import { makeCancelableEvent } from '../../common/cancelable-event';
import type { NativeWindow, WindowEventType } from '../platform/native';
import { ensureNativeStarted } from '../bootstrap';
import { startDevReload } from '../dev-reload';
import { makeDevWindowStateWriter, restoreDevBounds } from '../dev-window-state';
import { nativeApp } from '../native-app';
import type { Rect } from '../platform/native';
import { app } from './app';
import { isAppQuitting, setAppWindowCloser } from './app-lifecycle';
import { installWindowResolver, type PopupTarget } from './menu';
import { loadPreloadScript } from './preload';
import { dispatchProtocolRequest, protocol } from './protocol';
import { screen } from './screen';
import { session } from './session';
import {
  type LoadFileOptions,
  markWebContentsDestroyed,
  objectDestroyedError,
  WebContents,
} from './web-contents';
import { installChildWindowOpener } from './window-open';

export type WebPreferences = {
  /**
   * Script run before the page's own, in an isolated world (`contextIsolation: true`); expose
   * to the page with `contextBridge.exposeInMainWorld`. Windows has no isolated world yet: the
   * preload and `__bunmaska` are page-visible there, so treat loaded content as trusted.
   */
  readonly preload?: string;
};

export type BrowserWindowOptions = {
  readonly width?: number;
  readonly height?: number;
  readonly title?: string;
  /** Defaults to `true`. */
  readonly show?: boolean;
  /** Defaults to `true`. */
  readonly resizable?: boolean;
  /** `false` opens a frameless window. Defaults to `true`. */
  readonly frame?: boolean;
  /** Defaults to `false`. */
  readonly fullscreen?: boolean;
  readonly webPreferences?: WebPreferences;
};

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

/** Installed once, in dev, so a renderer change live-reloads instead of restarting. */
let devReloadInstalled = false;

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
  #destroyed = false;
  #resizable: boolean;
  #opacity = 1;
  #minWidth = 0;
  #minHeight = 0;

  constructor(options: BrowserWindowOptions = {}) {
    super();
    ensureNativeStarted();
    if (process.env['BUNMASKA_DEV'] === '1' && !devReloadInstalled) {
      devReloadInstalled = true;
      startDevReload(
        () => {
          for (const window of BrowserWindow.getAllWindows()) {
            window.webContents.reload();
          }
        },
        () => app.quit(),
      );
    }
    this.id = nextId;
    nextId += 1;

    this.#resizable = options.resizable ?? true;
    // Dev only: a supervisor restart is a fresh process, so window 1 reopens at its last bounds.
    const devStatePath = process.env['BUNMASKA_DEV_STATE'];
    const devBounds =
      this.id === 1
        ? restoreDevBounds(devStatePath, () => screen.getAllDisplays().map((d) => d.workArea))
        : undefined;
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
    const sessionUserAgent = session.defaultSession.getUserAgent();
    const effectiveUserAgent = sessionUserAgent !== '' ? sessionUserAgent : app.userAgentFallback;
    if (effectiveUserAgent !== '') {
      this.webContents.setUserAgent(effectiveUserAgent);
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
    if (devBounds !== undefined) {
      this.#native.setPosition(devBounds.x, devBounds.y);
    }
    if (devStatePath !== undefined && devStatePath !== '' && this.id === 1) {
      const write = makeDevWindowStateWriter(devStatePath, () => this.#native.getBounds());
      this.on('move', write);
      this.on('resize', write);
    }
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

  loadURL(url: string): void {
    this.webContents.loadURL(url);
  }

  loadFile(filePath: string, options?: LoadFileOptions): void {
    this.webContents.loadFile(filePath, options);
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

setAppWindowCloser(app, () => {
  for (const window of BrowserWindow.getAllWindows()) {
    window.close();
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
  const window = new BrowserWindow(options);
  window.loadURL(url);
});
