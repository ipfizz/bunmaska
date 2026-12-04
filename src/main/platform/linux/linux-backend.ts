import { FFIError } from '../../../common/errors';
import { CooperativePump } from '../../run-loop';
import type { NativeApplication, NativeWindow, NativeWindowOptions } from '../native';
import { ReadyLatch } from '../seam-state';
import { readBorrowedString } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { cstr } from '../cstr';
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

  showAboutPanel(about: { readonly name: string; readonly version: string }): void {
    const gtk = loadGtkFFI().symbols;
    const dialog = gtk.gtk_about_dialog_new(); // ponytail: no parent window
    if (dialog !== null) {
      gtk.gtk_about_dialog_set_program_name(dialog, cstr(about.name));
      gtk.gtk_about_dialog_set_version(dialog, cstr(about.version));
      gtk.gtk_window_present(dialog);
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
      return readBorrowedString(userAgent);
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
