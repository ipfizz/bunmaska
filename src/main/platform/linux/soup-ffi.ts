import { FFIType } from 'bun:ffi';
import { libraryAccessor } from '../library-accessor';
import { dlopenLinux } from './glib-ffi';

const LIBSOUP_PATH = 'libsoup-3.0.so.0';

export const SOUP_FFI_SYMBOLS = {
  // (name, value, domain, path, max_age /*int seconds; -1 = session cookie*/) -> SoupCookie*
  // (transfer-full: soup_cookie_free).
  soup_cookie_new: {
    args: [FFIType.cstring, FFIType.cstring, FFIType.cstring, FFIType.cstring, FFIType.i32],
    returns: FFIType.pointer,
  },
  soup_cookie_free: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  // The string getters return BORROWED `const char*`: never free them.
  soup_cookie_get_name: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  soup_cookie_get_value: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  soup_cookie_get_domain: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  soup_cookie_get_path: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  soup_cookie_get_secure: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  soup_cookie_get_http_only: {
    args: [FFIType.pointer],
    returns: FFIType.i32,
  },
  // (SoupCookie*) -> GDateTime* (BORROWED - do NOT unref; NULL for a session cookie).
  soup_cookie_get_expires: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  soup_cookie_set_secure: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  soup_cookie_set_http_only: {
    args: [FFIType.pointer, FFIType.i32],
    returns: FFIType.void,
  },
  // (SoupMessageHeadersType) -> SoupMessageHeaders*; RESPONSE is 1.
  soup_message_headers_new: {
    args: [FFIType.i32],
    returns: FFIType.pointer,
  },
  soup_message_headers_append: {
    args: [FFIType.pointer, FFIType.cstring, FFIType.cstring],
    returns: FFIType.void,
  },
  // (SoupMessageHeadersIter* out /*3 pointers*/, SoupMessageHeaders*)
  soup_message_headers_iter_init: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (iter, const char** name, const char** value) -> gboolean; the strings are borrowed.
  soup_message_headers_iter_next: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.i32,
  },
} as const;

/** `SOUP_MESSAGE_HEADERS_RESPONSE`, the type WebKit requires for a scheme response's headers. */
export const SOUP_MESSAGE_HEADERS_RESPONSE = 1;

/** `sizeof(SoupMessageHeadersIter)`: three pointers. */
export const SOUP_MESSAGE_HEADERS_ITER_SIZE = 24;

export const loadSoupFFI = libraryAccessor('linux', 'loadSoupFFI()', () =>
  dlopenLinux(LIBSOUP_PATH, SOUP_FFI_SYMBOLS),
);
