import type { Pointer } from 'bun:ffi';
import { createLogger } from '../../../common/logger';
import { isDevRestart } from '../../dev-reload';
import { cstr } from '../cstr';
import type {
  NativeWebContents,
  NativeWindow,
  NativeWindowOptions,
  Rect,
  WindowEventType,
} from '../native';
import { GTK_FALSE, GTK_TRUE, loadGtkFFI } from './gtk-ffi';
import { SignalRegistry } from './gtk-signals';
import { createGtkWindow } from './linux-toplevel';
import { LinuxWebContents } from './linux-web-contents';
import { LinuxWindowEvents } from './linux-window-events';
import { LinuxWindowMenus } from './linux-window-menus';

const log = createLogger('linux-backend');

/** Title and visibility are tracked in JS: GTK 4 has no reliable getters for them. */
export class LinuxWindow implements NativeWindow {
  readonly #window: Pointer;
  readonly #webContents: LinuxWebContents;
  readonly #menus: LinuxWindowMenus;
  readonly #registry = new SignalRegistry();
  readonly #events: LinuxWindowEvents;
  #title: string;
  #visible = false;
  #defaultWidth: number;
  #defaultHeight: number;
  #closed = false;
  readonly #closedCallbacks: Array<() => void> = [];
  #onClose: (() => boolean) | undefined;

  /** `relatedView` is the opener of a window.open popup. */
  constructor(options: NativeWindowOptions, relatedView?: Pointer) {
    this.#title = options.title;
    this.#defaultWidth = options.width;
    this.#defaultHeight = options.height;
    const window = createGtkWindow(options);
    this.#window = window;
    this.#webContents = new LinuxWebContents(
      options,
      (popup, opener) => {
        const popupWindow = new LinuxWindow(popup, opener);
        return { window: popupWindow, view: popupWindow.view() };
      },
      relatedView,
    );
    this.#menus = new LinuxWindowMenus({
      window,
      view: this.#webContents.view(),
      gtk: () => this.#gtk(),
      close: () => this.close(),
      minimize: () => this.minimize(),
    });
    this.#events = new LinuxWindowEvents(window, this.#registry, () => this.#requestClose());
    // A request like the title bar's, a tick later: never destroy the view inside its own signal.
    this.#webContents.onCloseRequest(() => setTimeout(() => this.close(), 0));
    if (options.show) {
      this.show();
    }
  }

  get webContents(): NativeWebContents {
    return this.#webContents;
  }

  /** @internal The `WebKitWebView*` this window hosts. */
  view(): Pointer {
    return this.#webContents.view();
  }

  setMenuBarVisible(visible: boolean): void {
    this.#menus.setMenuBarVisible(visible);
  }

  /** Native close: true vetoes; otherwise tear down and let GTK destroy the window. */
  #requestClose(): boolean {
    if (this.#closed) {
      return false;
    }
    if (this.#vetoed()) {
      return true;
    }
    this.#handleClosed();
    return false;
  }

  /** A throwing `close` listener does not veto: the window still closes, as in Electron. */
  #vetoed(): boolean {
    try {
      return this.#onClose?.() === true;
    } catch (error) {
      log.error("a 'close' listener threw; closing anyway", error);
      return false;
    }
  }

  #handleClosed(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#visible = false;
    this.#menus.closePopupMenu(); // drop any open context-menu popover before teardown.
    for (const callback of this.#closedCallbacks) {
      try {
        callback();
      } catch (error) {
        log.error("a 'closed' listener threw", error);
      }
    }
    this.#menus.release();
    this.#webContents.teardown();
    this.#registry.disconnectAll();
  }

  /** GTK symbols while the window lives; `undefined` once it is destroyed (freed). */
  #gtk(): ReturnType<typeof loadGtkFFI>['symbols'] | undefined {
    return this.#closed ? undefined : loadGtkFFI().symbols;
  }

  setTitle(title: string): void {
    this.#title = title;
    this.#gtk()?.gtk_window_set_title(this.#window, cstr(title));
  }

  getTitle(): string {
    return this.#title;
  }

  setSize(width: number, height: number): void {
    this.#defaultWidth = width;
    this.#defaultHeight = height;
    this.#gtk()?.gtk_window_set_default_size(this.#window, width, height);
  }

  setPosition(_x: number, _y: number): void {
    // No-op: GTK 4 has no client positioning; the compositor places windows (Wayland forbids it).
  }

  setBounds(bounds: Rect): void {
    this.setSize(bounds.width, bounds.height);
  }

  setResizable(resizable: boolean): void {
    this.#gtk()?.gtk_window_set_resizable(this.#window, resizable ? GTK_TRUE : GTK_FALSE);
  }

  setOpacity(opacity: number): void {
    this.#gtk()?.gtk_widget_set_opacity(this.#window, opacity);
  }

  setMinimumSize(width: number, height: number): void {
    this.#gtk()?.gtk_widget_set_size_request(this.#window, width, height);
  }

  center(): void {
    // No-op: see setPosition.
  }

  getBounds(): Rect {
    const gtk = this.#gtk();
    const width = gtk?.gtk_widget_get_width(this.#window) ?? 0;
    const height = gtk?.gtk_widget_get_height(this.#window) ?? 0;
    return {
      x: 0,
      y: 0,
      width: width > 0 ? width : this.#defaultWidth,
      height: height > 0 ? height : this.#defaultHeight,
    };
  }

  show(): void {
    const gtk = this.#gtk();
    if (gtk === undefined) {
      return;
    }
    gtk.gtk_widget_set_visible(this.#window, GTK_TRUE);
    // `present` requests focus; a dev respawn leaves the editor focused.
    if (!isDevRestart()) {
      gtk.gtk_window_present(this.#window);
    }
    this.#visible = true;
    this.#events.setMinimized(false);
    this.#events.emit('show');
  }

  hide(): void {
    const gtk = this.#gtk();
    if (gtk === undefined) {
      return;
    }
    gtk.gtk_widget_set_visible(this.#window, GTK_FALSE);
    this.#visible = false;
    this.#events.emit('hide');
  }

  isVisible(): boolean {
    return this.#visible;
  }

  /** Electron: a no-op while hidden, where GTK's present would show the window. */
  focus(): void {
    if (this.#visible) {
      this.#gtk()?.gtk_window_present(this.#window);
    }
  }

  minimize(): void {
    const gtk = this.#gtk();
    if (gtk !== undefined) {
      gtk.gtk_window_minimize(this.#window);
      this.#events.setMinimized(true);
    }
  }

  maximize(): void {
    this.#gtk()?.gtk_window_maximize(this.#window);
  }

  unmaximize(): void {
    this.#gtk()?.gtk_window_unmaximize(this.#window);
  }

  isMaximized(): boolean {
    return (this.#gtk()?.gtk_window_is_maximized(this.#window) ?? 0) !== 0;
  }

  /** X11 reports a window manager's minimize; on Wayland only this app's own calls count. */
  isMinimized(): boolean {
    return this.#events.minimized;
  }

  restore(): void {
    const gtk = this.#gtk();
    if (gtk !== undefined) {
      gtk.gtk_window_unminimize(this.#window);
      this.#events.setMinimized(false);
    }
  }

  isFocused(): boolean {
    return (this.#gtk()?.gtk_window_is_active(this.#window) ?? 0) !== 0;
  }

  setFullScreen(flag: boolean): void {
    const gtk = this.#gtk();
    if (flag) {
      gtk?.gtk_window_fullscreen(this.#window);
    } else {
      gtk?.gtk_window_unfullscreen(this.#window);
    }
  }

  isFullScreen(): boolean {
    return (this.#gtk()?.gtk_window_is_fullscreen(this.#window) ?? 0) !== 0;
  }

  setAlwaysOnTop(_flag: boolean): void {
    // No-op: GTK 4 dropped keep-above and has no portable replacement.
  }

  close(): void {
    if (this.#closed || this.#vetoed()) {
      return;
    }
    this.destroy(); // no-op when a `close` listener already destroyed the window
  }

  destroy(): void {
    if (this.#closed) {
      return;
    }
    this.#handleClosed();
    loadGtkFFI().symbols.gtk_window_destroy(this.#window);
  }

  onClosed(callback: () => void): void {
    this.#closedCallbacks.push(callback);
  }

  onClose(callback: () => boolean): void {
    this.#onClose = callback;
  }

  onWindowEvent(type: WindowEventType, callback: () => void): void {
    this.#events.on(type, callback);
  }

  popupMenu(menuHandle: bigint, x: number, y: number): void {
    this.#menus.popupMenu(menuHandle, x, y);
  }

  closePopupMenu(): void {
    this.#menus.closePopupMenu();
  }
}
