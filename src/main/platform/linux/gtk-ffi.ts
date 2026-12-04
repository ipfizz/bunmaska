import { FFIType } from 'bun:ffi';
import { libraryAccessor } from '../library-accessor';
import { dlopenLinux } from './glib-ffi';

const LIBGTK_PATH = 'libgtk-4.so.1';

/** `gboolean` values. */
export const GTK_TRUE = 1;
export const GTK_FALSE = 0;

export const GTK_FFI_SYMBOLS = {
  gtk_init_check: {
    args: [],
    returns: FFIType.i32,
  },
  gtk_window_new: {
    args: [],
    returns: FFIType.pointer,
  },
  gtk_window_set_title: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  gtk_window_set_default_size: {
    args: [FFIType.pointer, FFIType.i32, FFIType.i32],
    returns: FFIType.void,
  },
  // (widget, opacity 0..1) -> void
  gtk_widget_set_opacity: {
    args: [FFIType.pointer, FFIType.f64],
    returns: FFIType.void,
  },
  gtk_widget_set_size_request: {
    args: [FFIType.pointer, FFIType.i32, FFIType.i32],
    returns: FFIType.void,
  },
  gtk_window_present: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_window_set_child: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_widget_set_visible: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  gtk_window_destroy: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_window_minimize: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_window_unminimize: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_window_maximize: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_window_unmaximize: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_window_is_maximized: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  gtk_window_is_active: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  gtk_widget_get_width: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  gtk_widget_get_height: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  gtk_about_dialog_new: {
    args: [],
    returns: FFIType.pointer,
  },
  gtk_about_dialog_set_program_name: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  gtk_about_dialog_set_version: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  gtk_window_set_decorated: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  gtk_window_set_resizable: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  gtk_window_get_resizable: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  gtk_window_fullscreen: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_window_unfullscreen: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gtk_window_is_fullscreen: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  gtk_settings_get_default: {
    args: [],
    returns: FFIType.pointer,
  },
  gtk_print_settings_new: {
    args: [],
    returns: FFIType.pointer,
  },
  gtk_print_settings_set: {
    args: [FFIType.pointer, FFIType.cstring, FFIType.cstring],
    returns: FFIType.void,
  },
  // (GtkPrinterFunc func, data, GDestroyNotify destroy, gboolean wait) -> void. A TRUE wait runs
  // a nested main loop until every backend has listed (CUPS included): never pass TRUE (D020).
  gtk_enumerate_printers: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  // (printer) -> GtkPrintBackend* (transfer-none).
  gtk_printer_get_backend: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (GtkWidget*) -> GtkNative* (transfer-none): the window a widget is in.
  gtk_widget_get_native: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (GtkNative*) -> GdkSurface* (transfer-none; NULL until the window is realized).
  gtk_native_get_surface: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (printer) -> const char* (transfer-none; translated for the file printer).
  gtk_printer_get_name: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
} as const;

export const loadGtkFFI = libraryAccessor('linux', 'loadGtkFFI()', () =>
  dlopenLinux(LIBGTK_PATH, GTK_FFI_SYMBOLS),
);
