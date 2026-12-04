import { FFIType } from 'bun:ffi';
import { libraryAccessor } from '../library-accessor';
import { dlopenLinux } from './glib-ffi';

/** GTK 4 ships no libgdk-4: GDK's symbols live inside libgtk-4.so.1. */
const LIBGTK_PATH = 'libgtk-4.so.1';

export const GDK_FFI_SYMBOLS = {
  gdk_display_get_default: {
    args: [],
    returns: FFIType.pointer,
  },
  gdk_display_beep: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  gdk_display_get_clipboard: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (self, cancellable /*null*/, GAsyncReadyCallback, user_data /*null*/)
  gdk_clipboard_read_text_async: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (self, result, error /*null*/) -> transfer-full char* (NULL on empty/none)
  gdk_clipboard_read_text_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (self, mime_types /*NULL-terminated const char**/, io_priority, cancellable /*null*/,
  //  GAsyncReadyCallback, user_data /*null*/) -> void; negotiates a format and reads it.
  gdk_clipboard_read_async: {
    args: [
      FFIType.pointer,
      FFIType.pointer,
      FFIType.i32,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.pointer,
    ],
    returns: FFIType.void,
  },
  // (self, result, out_mime_type /*null*/, error /*null*/) -> transfer-full GInputStream* (NULL on none)
  gdk_clipboard_read_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (self, provider /*GdkContentProvider* | null to clear*/) -> gboolean
  gdk_clipboard_set_content: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.i32,
  },
  // (mime_type /*cstring*/, bytes /*GBytes*/) -> GdkContentProvider* (takes a ref on bytes)
  gdk_content_provider_new_for_bytes: {
    args: [FFIType.cstring, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (GdkContentProvider** providers, gsize n) -> GdkContentProvider*; it takes over each
  // provider's ref (transfer full), the array itself stays the caller's
  gdk_content_provider_new_union: {
    args: [FFIType.pointer, FFIType.u64],
    returns: FFIType.pointer,
  },
  // (self) -> GdkContentFormats* (owned by the clipboard; do NOT free)
  gdk_clipboard_get_formats: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (formats) -> transfer-full char* (space-separated mime list; free with g_free)
  gdk_content_formats_to_string: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (display) -> GListModel* of GdkMonitor (owned by GDK, do NOT unref the model)
  gdk_display_get_monitors: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (monitor, GdkRectangle* out) -> void; fills a 4 x i32 [x, y, width, height]
  gdk_monitor_get_geometry: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (monitor) -> int device-pixel scale factor (>= 1)
  gdk_monitor_get_scale_factor: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  // (monitor) -> const char* connector name such as "HDMI-A-1" (BORROWED; NULL when unknown).
  gdk_monitor_get_connector: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (display) -> GdkSeat* (transfer-none).
  gdk_display_get_default_seat: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (seat) -> GdkDevice* (transfer-none): the master pointer.
  gdk_seat_get_pointer: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (surface, device, double* x, double* y, GdkModifierType* mask) -> gboolean; the out-params
  // are filled whatever it returns.
  gdk_surface_get_device_position: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.i32,
  },
  // (toplevel, device, button, double x, double y /*surface coords*/, guint32 timestamp) -> void
  gdk_toplevel_begin_move: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.i32, FFIType.f64, FFIType.f64, FFIType.u32],
    returns: FFIType.void,
  },
  // (toplevel, GdkSurfaceEdge edge /*NW=0 .. SE=7*/, device, button, double x, double y,
  //  guint32 timestamp) -> void
  gdk_toplevel_begin_resize: {
    args: [
      FFIType.pointer,
      FFIType.i32,
      FFIType.pointer,
      FFIType.i32,
      FFIType.f64,
      FFIType.f64,
      FFIType.u32,
    ],
    returns: FFIType.void,
  },
  // (GdkToplevel*) -> GdkToplevelState flags (MINIMIZED = 1 << 0).
  gdk_toplevel_get_state: {
    args: [FFIType.pointer],
    returns: FFIType.u32,
  },
  // (GdkTexture*) -> GBytes* (+1, g_bytes_unref) of PNG data. GDK 4.6+.
  gdk_texture_save_to_png_bytes: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
} as const;

export const loadGdkFFI = libraryAccessor('linux', 'loadGdkFFI()', () =>
  dlopenLinux(LIBGTK_PATH, GDK_FFI_SYMBOLS),
);
