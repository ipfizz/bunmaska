import { FFIType } from 'bun:ffi';
import { libraryAccessor } from '../library-accessor';
import { dlopenLinux } from './glib-ffi';

/** JavaScriptCoreGTK is its own shared object, separate from libwebkitgtk. */
const LIBJSC_PATH = 'libjavascriptcoregtk-6.0.so.1';

export const JSC_FFI_SYMBOLS = {
  // (JSCValue*) -> char* (transfer-full): keep the pointer and g_free it, or every IPC message
  // leaks one string.
  jsc_value_to_string: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
} as const;

export const loadJscFFI = libraryAccessor('linux', 'loadJscFFI()', () =>
  dlopenLinux(LIBJSC_PATH, JSC_FFI_SYMBOLS),
);
