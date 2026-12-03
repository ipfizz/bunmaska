import { FFIType, type Pointer } from 'bun:ffi';
import { loadGioFFI } from '../../src/main/platform/linux/gio-ffi';
import { dlopenLinux, readBorrowedString } from '../../src/main/platform/linux/glib-ffi';
import { loadGObjectFFI } from '../../src/main/platform/linux/gobject-ffi';

/** GTK calls the backend never makes, to find, inspect and close its windows as a user would. */
const loadProbe = () =>
  dlopenLinux('libgtk-4.so.1', {
    gtk_window_get_toplevels: { args: [], returns: FFIType.pointer },
    gtk_window_get_title: { args: [FFIType.pointer], returns: FFIType.pointer },
    // Emits close-request as the title bar's button does; a no-op until the window is realized.
    gtk_window_close: { args: [FFIType.pointer], returns: FFIType.void },
    gtk_widget_get_visible: { args: [FFIType.pointer], returns: FFIType.i32 },
  });

let probe: ReturnType<typeof loadProbe> | undefined;

export const gtkProbe = (): ReturnType<typeof loadProbe>['symbols'] => {
  probe ??= loadProbe();
  return probe.symbols;
};

/** The live GtkWindow titled `title`, or `null` once GTK has destroyed it. */
export const gtkWindowTitled = (title: string): Pointer | null => {
  const gio = loadGioFFI().symbols;
  const toplevels = gtkProbe().gtk_window_get_toplevels();
  const count = toplevels === null ? 0 : gio.g_list_model_get_n_items(toplevels);
  for (let i = 0; i < count; i += 1) {
    const window = toplevels === null ? null : gio.g_list_model_get_item(toplevels, i);
    if (window === null) {
      continue;
    }
    const matches = readBorrowedString(gtkProbe().gtk_window_get_title(window)) === title;
    // get_item is transfer-full; GTK's own reference keeps the window alive until destroyed.
    loadGObjectFFI().symbols.g_object_unref(window);
    if (matches) {
      return window;
    }
  }
  return null;
};

export const requireGtkWindow = (title: string): Pointer => {
  const window = gtkWindowTitled(title);
  if (window === null) {
    throw new Error(`no GtkWindow titled ${title}`);
  }
  return window;
};
