import type { Pointer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { cstr } from '../cstr';
import type { NativeWindowOptions } from '../native';
import { loadGdkFFI } from './gdk-ffi';
import { readBorrowedString } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { GTK_FALSE, loadGtkFFI } from './gtk-ffi';

/** `GDK_TOPLEVEL_STATE_MINIMIZED`. */
const STATE_MINIMIZED = 1;

/** A new GtkWindow, titled, sized and framed as `options` ask. */
export const createGtkWindow = (options: NativeWindowOptions): Pointer => {
  const gtk = loadGtkFFI().symbols;
  const window = gtk.gtk_window_new();
  if (window === null) {
    throw new FFIError('gtk_window_new() returned NULL');
  }
  gtk.gtk_window_set_title(window, cstr(options.title));
  gtk.gtk_window_set_default_size(window, options.width, options.height);
  if (options.frame === false) {
    gtk.gtk_window_set_decorated(window, GTK_FALSE);
  }
  if (options.resizable === false) {
    gtk.gtk_window_set_resizable(window, GTK_FALSE);
  }
  if (options.fullscreen === true) {
    gtk.gtk_window_fullscreen(window);
  }
  return window;
};

let x11: boolean | undefined;

/**
 * GDK's minimized state of `window`; `undefined` where GDK cannot know it: before the window is
 * realized, and on Wayland, whose xdg-shell never tells a client it was minimized.
 */
export const reportedMinimized = (window: Pointer): boolean | undefined => {
  if (x11 === undefined) {
    const display = loadGdkFFI().symbols.gdk_display_get_default();
    const type =
      display === null ? null : loadGObjectFFI().symbols.g_type_name_from_instance(display);
    x11 = readBorrowedString(type) === 'GdkX11Display';
  }
  const surface = x11 ? loadGtkFFI().symbols.gtk_native_get_surface(window) : null;
  return surface === null
    ? undefined
    : (loadGdkFFI().symbols.gdk_toplevel_get_state(surface) & STATE_MINIMIZED) !== 0;
};
