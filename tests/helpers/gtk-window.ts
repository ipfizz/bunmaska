import { FFIType, type Pointer } from 'bun:ffi';
import { cstr } from '../../src/main/platform/cstr';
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

const loadXlib = () =>
  dlopenLinux('libX11.so.6', {
    XOpenDisplay: { args: [FFIType.cstring], returns: FFIType.pointer },
    XInternAtom: { args: [FFIType.pointer, FFIType.cstring, FFIType.i32], returns: FFIType.u64 },
    // (display, window, property, type, format, mode, data, nelements): format-32 data is C longs.
    XChangeProperty: {
      args: [
        FFIType.pointer,
        FFIType.u64,
        FFIType.u64,
        FFIType.u64,
        FFIType.i32,
        FFIType.i32,
        FFIType.pointer,
        FFIType.i32,
      ],
      returns: FFIType.i32,
    },
    XSync: { args: [FFIType.pointer, FFIType.i32], returns: FFIType.i32 },
    XCloseDisplay: { args: [FFIType.pointer], returns: FFIType.i32 },
  });

const loadGdkX11 = () =>
  dlopenLinux('libgtk-4.so.1', {
    gtk_native_get_surface: { args: [FFIType.pointer], returns: FFIType.pointer },
    gdk_x11_surface_get_xid: { args: [FFIType.pointer], returns: FFIType.u64 },
  });

const XA_ATOM = 4n;
const PROP_MODE_REPLACE = 0;

/** A second X client that sets `_NET_WM_STATE` on `window` the way an EWMH window manager does. */
export const fakeWindowManager = (
  window: Pointer,
): { readonly setHidden: (hidden: boolean) => void; readonly close: () => void } => {
  const x = loadXlib().symbols;
  const gdk = loadGdkX11().symbols;
  const surface = gdk.gtk_native_get_surface(window);
  if (surface === null) {
    throw new Error('the window has no GdkSurface yet');
  }
  const xid = gdk.gdk_x11_surface_get_xid(surface);
  const display = x.XOpenDisplay(null);
  if (display === null) {
    throw new Error('XOpenDisplay failed for the fake window manager');
  }
  const state = x.XInternAtom(display, cstr('_NET_WM_STATE'), 0);
  const hidden = new BigUint64Array([x.XInternAtom(display, cstr('_NET_WM_STATE_HIDDEN'), 0)]);
  return {
    setHidden: (on) => {
      x.XChangeProperty(display, xid, state, XA_ATOM, 32, PROP_MODE_REPLACE, hidden, on ? 1 : 0);
      x.XSync(display, 0);
    },
    close: () => {
      x.XCloseDisplay(display);
    },
  };
};
