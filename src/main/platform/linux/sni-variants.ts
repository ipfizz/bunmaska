import { type Pointer, ptr, toArrayBuffer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { cstr } from '../cstr';
import { loadGdkPixbufFFI } from './gdk-pixbuf-ffi';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';

// The StatusNotifierItem wire values: GVariant builders and the IconPixmap pixel encoding.

/** One `GVariantType*` per type string, never freed. */
const variantTypes = new Map<string, Pointer>();
const variantType = (typeString: string): Pointer => {
  const cached = variantTypes.get(typeString);
  if (cached !== undefined) {
    return cached;
  }
  const t = loadGlibFFI().symbols.g_variant_type_new(cstr(typeString));
  if (t === null) {
    throw new FFIError(`g_variant_type_new('${typeString}') returned null`);
  }
  variantTypes.set(typeString, t);
  return t;
};

/**
 * GdkPixbuf rows (RGB or RGBA, rowstride-padded) to packed ARGB32 in NETWORK byte order, the
 * IconPixmap wire format. Only pixel bytes are swapped: width and height stay native through
 * g_variant_new_int32. A 3-channel source gets A=0xFF.
 */
export const rgbaToArgb32Network = (
  pixels: Uint8Array,
  width: number,
  height: number,
  rowstride: number,
  nChannels: number,
): Uint8Array => {
  const out = new Uint8Array(width * height * 4);
  let o = 0;
  for (let y = 0; y < height; y++) {
    let p = y * rowstride;
    for (let x = 0; x < width; x++) {
      const r = pixels[p] ?? 0;
      const g = pixels[p + 1] ?? 0;
      const b = pixels[p + 2] ?? 0;
      const a = nChannels >= 4 ? (pixels[p + 3] ?? 0xff) : 0xff;
      out[o] = a;
      out[o + 1] = r;
      out[o + 2] = g;
      out[o + 3] = b;
      o += 4;
      p += nChannels;
    }
  }
  return out;
};

export type Icon = { argb: Uint8Array; width: number; height: number };

/** Null when the file is unreadable. */
export const decodeIcon = (path: string): Icon | null => {
  const pix = loadGdkPixbufFFI();
  const pixbuf = pix.symbols.gdk_pixbuf_new_from_file(cstr(path), null);
  if (pixbuf === null) {
    return null;
  }
  const width = pix.symbols.gdk_pixbuf_get_width(pixbuf);
  const height = pix.symbols.gdk_pixbuf_get_height(pixbuf);
  const rowstride = pix.symbols.gdk_pixbuf_get_rowstride(pixbuf);
  const nChannels = pix.symbols.gdk_pixbuf_get_n_channels(pixbuf);
  const pixelsPtr = pix.symbols.gdk_pixbuf_get_pixels(pixbuf);
  let icon: Icon | null = null;
  if (pixelsPtr !== null && width > 0 && height > 0) {
    const view = new Uint8Array(toArrayBuffer(pixelsPtr, 0, height * rowstride));
    icon = { argb: rgbaToArgb32Network(view, width, height, rowstride, nChannels), width, height };
  }
  loadGObjectFFI().symbols.g_object_unref(pixbuf); // the pixels were copied into `argb`
  return icon;
};

/** A floating one-frame `a(iiay)`; its `ay` is a copy of `icon.argb`. */
export const buildIconPixmap = (icon: Icon): Pointer | null => {
  const g = loadGlibFFI().symbols;
  const builder = g.g_variant_builder_new(variantType('a(iiay)'));
  g.g_variant_builder_open(builder, variantType('(iiay)'));
  g.g_variant_builder_add_value(builder, g.g_variant_new_int32(icon.width));
  g.g_variant_builder_add_value(builder, g.g_variant_new_int32(icon.height));
  g.g_variant_builder_add_value(
    builder,
    g.g_variant_new_fixed_array(variantType('y'), ptr(icon.argb), BigInt(icon.argb.length), 1n),
  );
  g.g_variant_builder_close(builder);
  const value = g.g_variant_builder_end(builder);
  g.g_variant_builder_unref(builder);
  return value;
};

/** A floating `a(iiay)` with no frames. */
export const buildEmptyPixmap = (): Pointer | null => {
  const g = loadGlibFFI().symbols;
  const builder = g.g_variant_builder_new(variantType('a(iiay)'));
  const value = g.g_variant_builder_end(builder);
  g.g_variant_builder_unref(builder);
  return value;
};

/** A floating `(sa(iiay)ss)`: (iconName, no pixmaps, title, description). */
export const buildToolTip = (title: string, text: string): Pointer | null => {
  const g = loadGlibFFI().symbols;
  const builder = g.g_variant_builder_new(variantType('(sa(iiay)ss)'));
  g.g_variant_builder_add_value(builder, g.g_variant_new_string(cstr('')));
  g.g_variant_builder_add_value(builder, buildEmptyPixmap());
  g.g_variant_builder_add_value(builder, g.g_variant_new_string(cstr(title)));
  g.g_variant_builder_add_value(builder, g.g_variant_new_string(cstr(text)));
  const value = g.g_variant_builder_end(builder);
  g.g_variant_builder_unref(builder);
  return value;
};

/** Fill a getter's `GError**`: GDBus g_asserts (aborts) on a NULL Get value without one. */
export const setGError = (out: Pointer | null, message: string): void => {
  if (out === null) {
    return; // GetAll passes NULL and skips the property.
  }
  const g = loadGlibFFI().symbols;
  const domain = g.g_quark_from_string(cstr('bunmaska-tray'));
  const gerror = g.g_error_new_literal(domain, 0, cstr(message));
  new BigUint64Array(toArrayBuffer(out, 0, 8))[0] = BigInt(gerror ?? 0);
};

/** A floating one-string tuple `(s)`, or null. */
export const stringTuple = (value: string): Pointer | null => {
  const g = loadGlibFFI().symbols;
  const child = g.g_variant_new_string(cstr(value));
  return child === null ? null : g.g_variant_new_tuple(new BigUint64Array([BigInt(child)]), 1n);
};
