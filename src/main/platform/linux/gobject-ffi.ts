import { FFIType } from 'bun:ffi';
import { libraryAccessor } from '../library-accessor';
import { dlopenLinux } from './glib-ffi';

const LIBGOBJECT_PATH = 'libgobject-2.0.so.0';

/** Default `GConnectFlags` (no after/swapped) for `g_signal_connect_data`. */
export const G_CONNECT_DEFAULT = 0;

/** `gulong` handler ids and `GType`s are u64 (BigInt), never pointer. */
export const GOBJECT_FFI_SYMBOLS = {
  g_signal_connect_data: {
    args: [
      FFIType.pointer,
      FFIType.cstring,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.u32,
    ],
    returns: FFIType.u64,
  },
  g_signal_handler_disconnect: {
    args: [FFIType.pointer, FFIType.u64],
    returns: FFIType.void,
  },
  g_object_ref: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  g_object_unref: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  // C varargs pinned to (type, name, value, NULL): one pointer-valued property, or a NULL name
  // for none. The trailing NULL terminator is mandatory or g_object_new walks past the args.
  g_object_new: {
    args: [FFIType.u64, FFIType.cstring, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // C varargs pinned to (object, name, &out, NULL): reads ONE property into a caller-owned buffer.
  g_object_get: {
    args: [FFIType.pointer, FFIType.cstring, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (GTypeInstance*) -> const gchar* (static, never freed): G_OBJECT_TYPE_NAME.
  g_type_name_from_instance: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
} as const;

export const loadGObjectFFI = libraryAccessor('linux', 'loadGObjectFFI()', () =>
  dlopenLinux(LIBGOBJECT_PATH, GOBJECT_FFI_SYMBOLS),
);

/** `g_object_new` pinned to (type, name, value, name, value, NULL): two pointer-valued properties. */
export const GOBJECT_NEW_PAIR_SYMBOLS = {
  g_object_new: {
    args: [
      FFIType.u64,
      FFIType.cstring,
      FFIType.pointer,
      FFIType.cstring,
      FFIType.pointer,
      FFIType.pointer,
    ],
    returns: FFIType.pointer,
  },
} as const;

export const loadGObjectNewPair = libraryAccessor('linux', 'loadGObjectNewPair()', () =>
  dlopenLinux(LIBGOBJECT_PATH, GOBJECT_NEW_PAIR_SYMBOLS),
);
