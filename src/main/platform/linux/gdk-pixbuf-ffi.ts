import { FFIType } from 'bun:ffi';
import { UnsupportedPlatformError } from '../../../common/errors';
import { currentPlatform } from '../../../common/platform';
import { dlopenLinux } from './glib-ffi';

const LIBGDK_PIXBUF_PATH = 'libgdk_pixbuf-2.0.so.0';

export const GDK_PIXBUF_FFI_SYMBOLS = {
  // (filename, GError** error) -> GdkPixbuf* (transfer-full; NULL on failure)
  gdk_pixbuf_new_from_file: {
    args: [FFIType.cstring, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (GInputStream*, GCancellable* /*null*/, GError** error) -> GdkPixbuf* (transfer-full; NULL on failure)
  gdk_pixbuf_new_from_stream: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  gdk_pixbuf_get_width: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  gdk_pixbuf_get_height: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  // (GdkPixbuf*) -> guchar* to the packed pixel rows (BORROWED - owned by the pixbuf).
  gdk_pixbuf_get_pixels: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (GdkPixbuf*) -> int rowstride (bytes per row; >= width*n_channels, often padded).
  gdk_pixbuf_get_rowstride: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  // (GdkPixbuf*) -> int channels (3 = RGB, 4 = RGBA).
  gdk_pixbuf_get_n_channels: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  // (src, dest_width, dest_height, GdkInterpType /*BILINEAR=2*/) -> GdkPixbuf* (transfer-full)
  gdk_pixbuf_scale_simple: {
    args: [FFIType.pointer, FFIType.i32, FFIType.i32, FFIType.i32],
    returns: FFIType.pointer,
  },
  // (src, x, y, w, h) -> GdkPixbuf* (transfer-full; SHARES the parent's pixels + refs it).
  gdk_pixbuf_new_subpixbuf: {
    args: [FFIType.pointer, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32],
    returns: FFIType.pointer,
  },
  // (src) -> GdkPixbuf* (transfer-full; an INDEPENDENT pixel copy that detaches a subpixbuf).
  gdk_pixbuf_copy: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // gboolean is i32, never bool.
  gdk_pixbuf_get_has_alpha: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  // (colorspace, gboolean has_alpha, bits_per_sample, width, height) -> GdkPixbuf* (uninitialized pixels)
  gdk_pixbuf_new: {
    args: [FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32],
    returns: FFIType.pointer,
  },
  // (GdkPixbuf*, guint32 pixel as 0xRRGGBBAA)
  gdk_pixbuf_fill: {
    args: [FFIType.pointer, FFIType.u32],
    returns: FFIType.void,
  },
  // (src, dest, dest_x, dest_y, dest_w, dest_h, offset_x, offset_y, scale_x, scale_y, GdkInterpType, overall_alpha)
  gdk_pixbuf_composite: {
    args: [
      FFIType.pointer,
      FFIType.pointer,
      FFIType.i32,
      FFIType.i32,
      FFIType.i32,
      FFIType.i32,
      FFIType.f64,
      FFIType.f64,
      FFIType.f64,
      FFIType.f64,
      FFIType.i32,
      FFIType.i32,
    ],
    returns: FFIType.void,
  },
  // (GdkPixbuf*, gchar** buffer /*out*/, gsize* buffer_size /*out*/, type, char** keys /*null*/, char** vals /*null*/, GError** error) -> gboolean
  gdk_pixbuf_save_to_bufferv: {
    args: [
      FFIType.pointer,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.cstring,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.pointer,
    ],
    returns: FFIType.i32,
  },
} as const;

const cache: { ffi: ReturnType<typeof dlopenLinux<typeof GDK_PIXBUF_FFI_SYMBOLS>> | undefined } = {
  ffi: undefined,
};

export const loadGdkPixbufFFI = () => {
  const platform = currentPlatform();
  if (platform !== 'linux') {
    throw new UnsupportedPlatformError(
      `loadGdkPixbufFFI() is only supported on Linux; current platform is ${platform}`,
    );
  }
  if (cache.ffi) {
    return cache.ffi;
  }
  const ffi = dlopenLinux(LIBGDK_PIXBUF_PATH, GDK_PIXBUF_FFI_SYMBOLS);
  cache.ffi = ffi;
  return ffi;
};
