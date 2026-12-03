import type { Pointer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { cstr } from '../cstr';
import type { NativeWindowOptions } from '../native';
import { GTK_FALSE, loadGtkFFI } from './gtk-ffi';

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
