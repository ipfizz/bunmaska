import type { Pointer } from 'bun:ffi';
import type { WindowEventType } from '../native';
import { loadGtkFFI } from './gtk-ffi';
import { makeCloseRequestCallback, makeNotifyCallback, type SignalRegistry } from './gtk-signals';
import { reportedMinimized } from './linux-toplevel';

/** A GtkWindow's signals as Electron's window events, each fired on a real change. */
export class LinuxWindowEvents {
  readonly #handlers = new Map<WindowEventType, () => void>();
  #active = false;
  #maximized = false;
  #minimized = false;

  /** `onCloseRequest` answers the title bar's close: `true` vetoes. */
  constructor(window: Pointer, registry: SignalRegistry, onCloseRequest: () => boolean) {
    const gtk = loadGtkFFI().symbols;
    registry.connect(window, 'close-request', makeCloseRequestCallback(onCloseRequest));
    registry.connect(
      window,
      'notify::is-active',
      makeNotifyCallback(() => {
        const active = gtk.gtk_window_is_active(window) !== 0;
        if (active === this.#active) {
          return;
        }
        this.#active = active;
        if (active) {
          this.setMinimized(false); // Wayland's only sign of a restore: GDK reports no minimize there
        }
        this.emit(active ? 'focus' : 'blur');
      }),
    );
    // GTK 4.12+ suspends a window that X11's window manager minimizes, and notifies it here.
    registry.connect(
      window,
      'notify::suspended',
      makeNotifyCallback(() => {
        const minimized = reportedMinimized(window);
        if (minimized !== undefined) {
          this.setMinimized(minimized);
        }
      }),
    );
    // GTK 4 leaves default-width/height untouched while maximized or fullscreen.
    registry.connect(
      window,
      'notify::maximized',
      makeNotifyCallback(() => {
        const maximized = gtk.gtk_window_is_maximized(window) !== 0;
        if (maximized === this.#maximized) {
          return;
        }
        this.#maximized = maximized;
        this.emit('resize');
        this.emit(maximized ? 'maximize' : 'unmaximize');
      }),
    );
    registry.connect(
      window,
      'notify::fullscreened',
      makeNotifyCallback(() => this.emit('resize')),
    );
    // One thunk per signal, so the registry closes each exactly once.
    registry.connect(
      window,
      'notify::default-width',
      makeNotifyCallback(() => this.emit('resize')),
    );
    registry.connect(
      window,
      'notify::default-height',
      makeNotifyCallback(() => this.emit('resize')),
    );
  }

  /** One registration per type; a later one replaces it. */
  on(type: WindowEventType, callback: () => void): void {
    this.#handlers.set(type, callback);
  }

  emit(type: WindowEventType): void {
    this.#handlers.get(type)?.();
  }

  get minimized(): boolean {
    return this.#minimized;
  }

  /** Emits `minimize` or `restore` on a change only, whoever reports it. */
  setMinimized(minimized: boolean): void {
    if (minimized !== this.#minimized) {
      this.#minimized = minimized;
      this.emit(minimized ? 'minimize' : 'restore');
    }
  }
}
