import { CString } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { CooperativePump } from '../../run-loop';
import type { NativeApplication, NativeWindow, NativeWindowOptions } from '../native';
import { ReadyLatch } from '../seam-state';
import { loadGObjectFFI } from './gobject-ffi';
import { loadGtkFFI } from './gtk-ffi';
import { createLinuxDrain } from './gtk-run-loop';
import { LinuxWindow } from './linux-window';
import { loadWebKitGtkFFI } from './webkitgtk-ffi';

// Never GtkApplication or g_main_loop_run: both block Bun's only thread (D020).

export class LinuxApplication implements NativeApplication {
  #pump: CooperativePump | undefined;
  #started = false;
  readonly #ready = new ReadyLatch();

  start(): void {
    if (this.#started) {
      return;
    }
    const gtk = loadGtkFFI();
    if (gtk.symbols.gtk_init_check() === 0) {
      throw new FFIError('gtk_init_check() failed: no display available for the Linux backend');
    }
    this.#started = true;
    // Pump first: a throwing 'ready' listener must not leave GTK unpumped.
    this.#pump = new CooperativePump(createLinuxDrain());
    this.#pump.start();
    this.#ready.markReady();
  }

  onReady(callback: () => void): void {
    this.#ready.onReady(callback);
  }

  showAboutPanel(): void {
    const gtk = loadGtkFFI();
    const dialog = gtk.symbols.gtk_about_dialog_new(); // ponytail: no name, version or parent; needs gtk_about_dialog_set_* in gtk-ffi
    if (dialog !== null) {
      gtk.symbols.gtk_window_present(dialog);
    }
  }

  /** A fresh WebKitSettings carries the engine's default User-Agent. */
  defaultUserAgent(): string {
    const webkit = loadWebKitGtkFFI().symbols;
    const settings = webkit.webkit_settings_new();
    if (settings === null) {
      return '';
    }
    try {
      const userAgent = webkit.webkit_settings_get_user_agent(settings);
      return userAgent === null ? '' : new CString(userAgent).toString();
    } finally {
      loadGObjectFFI().symbols.g_object_unref(settings);
    }
  }

  createWindow(options: NativeWindowOptions): NativeWindow {
    return new LinuxWindow(options);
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

export const createLinuxApplication = (): NativeApplication => new LinuxApplication();
