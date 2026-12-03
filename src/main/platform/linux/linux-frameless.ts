import type { Pointer } from 'bun:ffi';
import { loadGdkFFI } from './gdk-ffi';
import { loadGtkFFI } from './gtk-ffi';

/** `GdkSurfaceEdge`, by the edge names the press script posts. */
const SURFACE_EDGES: ReadonlyMap<string, number> = new Map([
  ['nw', 0],
  ['n', 1],
  ['ne', 2],
  ['w', 3],
  ['e', 4],
  ['sw', 5],
  ['s', 6],
  ['se', 7],
]);
/** `GDK_BUTTON1_MASK`: the left button is still down. */
const BUTTON1_MASK = 1 << 8;
const LEFT_BUTTON = 1;
/** `GDK_CURRENT_TIME`. */
const CURRENT_TIME = 0;

export type WindowOp =
  | { readonly kind: 'move' }
  | { readonly kind: 'resize'; readonly edge: number };

/** What a frameless page's press asks of its window; `canResize`: resizable and neither maximized nor fullscreen. */
export const windowOpFor = (json: string, canResize: boolean): WindowOp | undefined => {
  let message: unknown;
  try {
    message = JSON.parse(json);
  } catch {
    return undefined;
  }
  if (typeof message !== 'object' || message === null) {
    return undefined;
  }
  const { op, edge, drag } = message as { op?: unknown; edge?: unknown; drag?: unknown };
  const surfaceEdge = typeof edge === 'string' ? SURFACE_EDGES.get(edge) : undefined;
  if (op === 'resize' && surfaceEdge !== undefined) {
    if (canResize) {
      return { kind: 'resize', edge: surfaceEdge };
    }
    return drag === true ? { kind: 'move' } : undefined;
  }
  return op === 'drag' ? { kind: 'move' } : undefined;
};

/**
 * Hands a frameless page's press to the window manager: a move, or a resize from an edge, of the
 * window hosting `view`. The page reports the press after it happened, so one already released
 * starts nothing.
 */
export const runWindowOp = (view: Pointer, json: string): void => {
  const gtk = loadGtkFFI().symbols;
  const gdk = loadGdkFFI().symbols;
  const window = gtk.gtk_widget_get_native(view);
  const surface = window === null ? null : gtk.gtk_native_get_surface(window);
  const display = gdk.gdk_display_get_default();
  const seat = display === null ? null : gdk.gdk_display_get_default_seat(display);
  const pointer = seat === null ? null : gdk.gdk_seat_get_pointer(seat);
  if (window === null || surface === null || pointer === null) {
    return;
  }
  const canResize =
    gtk.gtk_window_get_resizable(window) !== 0 &&
    gtk.gtk_window_is_maximized(window) === 0 &&
    gtk.gtk_window_is_fullscreen(window) === 0;
  const op = windowOpFor(json, canResize);
  const x = new Float64Array(1);
  const y = new Float64Array(1);
  const mask = new Uint32Array(1);
  gdk.gdk_surface_get_device_position(surface, pointer, x, y, mask);
  if (op === undefined || ((mask[0] ?? 0) & BUTTON1_MASK) === 0) {
    return;
  }
  const [px, py] = [x[0] ?? 0, y[0] ?? 0];
  if (op.kind === 'move') {
    gdk.gdk_toplevel_begin_move(surface, pointer, LEFT_BUTTON, px, py, CURRENT_TIME);
  } else {
    gdk.gdk_toplevel_begin_resize(surface, op.edge, pointer, LEFT_BUTTON, px, py, CURRENT_TIME);
  }
};
