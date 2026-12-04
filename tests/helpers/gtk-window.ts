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

/** Every live GtkWindow, dialogs included. */
export const gtkToplevels = (): Pointer[] => {
  const gio = loadGioFFI().symbols;
  const toplevels = gtkProbe().gtk_window_get_toplevels();
  const count = toplevels === null ? 0 : gio.g_list_model_get_n_items(toplevels);
  const windows: Pointer[] = [];
  for (let i = 0; i < count; i += 1) {
    const window = toplevels === null ? null : gio.g_list_model_get_item(toplevels, i);
    if (window !== null) {
      // get_item is transfer-full; GTK's own reference keeps the window alive until destroyed.
      loadGObjectFFI().symbols.g_object_unref(window);
      windows.push(window);
    }
  }
  return windows;
};

/** The live GtkWindow titled `title`, or `null` once GTK has destroyed it. */
export const gtkWindowTitled = (title: string): Pointer | null =>
  gtkToplevels().find(
    (window) => readBorrowedString(gtkProbe().gtk_window_get_title(window)) === title,
  ) ?? null;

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
    // (display, drawable, Window* root, int* x, int* y, unsigned* width, unsigned* height,
    //  unsigned* border, unsigned* depth) -> Status; x/y are parent-relative (the root, no WM).
    XGetGeometry: {
      args: [
        FFIType.pointer,
        FFIType.u64,
        FFIType.pointer,
        FFIType.pointer,
        FFIType.pointer,
        FFIType.pointer,
        FFIType.pointer,
        FFIType.pointer,
        FFIType.pointer,
      ],
      returns: FFIType.i32,
    },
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

/** The X window behind a realized GtkWindow (GDK_BACKEND=x11). */
export const x11WindowOf = (window: Pointer): bigint => {
  const gdk = loadGdkX11().symbols;
  const surface = gdk.gtk_native_get_surface(window);
  if (surface === null) {
    throw new Error('the window has no GdkSurface yet');
  }
  return gdk.gdk_x11_surface_get_xid(surface);
};

/** A second X client, independent of GDK's connection. */
export const openXClient = (): Pointer => {
  const display = loadXlib().symbols.XOpenDisplay(null);
  if (display === null) {
    throw new Error('XOpenDisplay failed for a second X client');
  }
  return display;
};

export const closeXClient = (display: Pointer): void => {
  loadXlib().symbols.XCloseDisplay(display);
};

/** Where the X server has `xid`, in root coordinates while no window manager reparents it. */
export const x11Geometry = (
  display: Pointer,
  xid: bigint,
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } => {
  const root = new BigUint64Array(1);
  const x = new Int32Array(1);
  const y = new Int32Array(1);
  const width = new Uint32Array(1);
  const height = new Uint32Array(1);
  const border = new Uint32Array(1);
  const depth = new Uint32Array(1);
  loadXlib().symbols.XGetGeometry(display, xid, root, x, y, width, height, border, depth);
  return { x: x[0] ?? 0, y: y[0] ?? 0, width: width[0] ?? 0, height: height[0] ?? 0 };
};

/** A second X client that sets `_NET_WM_STATE` on `window` the way an EWMH window manager does. */
export const fakeWindowManager = (
  window: Pointer,
): { readonly setHidden: (hidden: boolean) => void; readonly close: () => void } => {
  const x = loadXlib().symbols;
  const xid = x11WindowOf(window);
  const display = openXClient();
  const state = x.XInternAtom(display, cstr('_NET_WM_STATE'), 0);
  const hidden = new BigUint64Array([x.XInternAtom(display, cstr('_NET_WM_STATE_HIDDEN'), 0)]);
  return {
    setHidden: (on) => {
      x.XChangeProperty(display, xid, state, XA_ATOM, 32, PROP_MODE_REPLACE, hidden, on ? 1 : 0);
      x.XSync(display, 0);
    },
    close: () => {
      closeXClient(display);
    },
  };
};
