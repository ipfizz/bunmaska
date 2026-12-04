import type { Pointer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { cstr } from '../cstr';
import { loadGlibFFI } from './glib-ffi';

/** One `GVariantType*` per type string, never freed. */
const variantTypes = new Map<string, Pointer>();
export const variantType = (typeString: string): Pointer => {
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

/** A floating tuple that sinks its floating `children`; null if any child is null. */
export const tuple = (...children: ReadonlyArray<Pointer | null>): Pointer | null => {
  const addresses = children.map((child) => (child === null ? 0n : BigInt(child)));
  if (addresses.includes(0n)) {
    return null;
  }
  return loadGlibFFI().symbols.g_variant_new_tuple(
    new BigUint64Array(addresses),
    BigInt(addresses.length),
  );
};

/** A floating array of `type` (`'as'`, `'a{sv}'`...) that sinks its floating `values`. */
export const arrayOf = (type: string, values: ReadonlyArray<Pointer | null>): Pointer | null => {
  const g = loadGlibFFI().symbols;
  const builder = g.g_variant_builder_new(variantType(type));
  for (const value of values) {
    if (value !== null) {
      g.g_variant_builder_add_value(builder, value);
    }
  }
  const built = g.g_variant_builder_end(builder);
  g.g_variant_builder_unref(builder);
  return built;
};

/**
 * Child `index` of the borrowed `container`, passed to `read` only when its type string is
 * `type`: `g_variant_get_child_value` past the end and a getter on the wrong type ABORT the
 * process, which no try/catch can stop. Null otherwise; the child is unref'd here.
 */
export const readChild = <T>(
  container: Pointer,
  index: number,
  type: string,
  read: (child: Pointer) => T,
): T | null => {
  const glib = loadGlibFFI().symbols;
  if (glib.g_variant_n_children(container) <= BigInt(index)) {
    return null;
  }
  const child = glib.g_variant_get_child_value(container, BigInt(index));
  if (child === null) {
    return null;
  }
  try {
    return glib.g_variant_get_type_string(child)?.toString() === type ? read(child) : null;
  } finally {
    glib.g_variant_unref(child);
  }
};

/** Every child of the borrowed `array` that has `type`, read by `read`. */
export const readArray = <T>(array: Pointer, type: string, read: (child: Pointer) => T): T[] => {
  const values: T[] = [];
  const count = Number(loadGlibFFI().symbols.g_variant_n_children(array));
  for (let i = 0; i < count; i += 1) {
    const value = readChild(array, i, type, read);
    if (value !== null) {
      values.push(value);
    }
  }
  return values;
};

/** The borrowed `a{sv}` `dict`'s value under `key` when it has `type`, else null. */
export const lookupValue = <T>(
  dict: Pointer,
  key: string,
  type: string,
  read: (value: Pointer) => T,
): T | null => {
  const glib = loadGlibFFI().symbols;
  const value = glib.g_variant_lookup_value(dict, cstr(key), variantType(type));
  if (value === null) {
    return null;
  }
  try {
    return read(value);
  } finally {
    glib.g_variant_unref(value);
  }
};

/** Readers for {@link readChild}; each needs the type it names. */
export const readBoolean = (value: Pointer): boolean =>
  loadGlibFFI().symbols.g_variant_get_boolean(value) !== 0;

export const readUint32 = (value: Pointer): number =>
  loadGlibFFI().symbols.g_variant_get_uint32(value);

export const readInt32 = (value: Pointer): number =>
  loadGlibFFI().symbols.g_variant_get_int32(value);

/** An `s`, `o` or `g` value. */
export const readString = (value: Pointer): string =>
  loadGlibFFI().symbols.g_variant_get_string(value, null)?.toString() ?? '';
