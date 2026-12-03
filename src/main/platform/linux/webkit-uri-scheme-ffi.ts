import { FFIType } from 'bun:ffi';
import { libraryAccessor } from '../library-accessor';
import { dlopenLinux } from './glib-ffi';
import { LIBWEBKITGTK_PATH } from './webkitgtk-ffi';

/** A scheme request's method, headers and body, and a response with a status and headers (2.40). */
export const WEBKIT_URI_SCHEME_FFI_SYMBOLS = {
  // -> const char*, borrowed
  webkit_uri_scheme_request_get_http_method: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // -> SoupMessageHeaders*, borrowed
  webkit_uri_scheme_request_get_http_headers: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // -> GInputStream*, transfer full; NULL without a body
  webkit_uri_scheme_request_get_http_body: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (GInputStream*, gint64 length) -> WebKitURISchemeResponse*, transfer full
  webkit_uri_scheme_response_new: {
    args: [FFIType.pointer, FFIType.i64],
    returns: FFIType.pointer,
  },
  // (response, guint status, const char* reason /*NULL: the standard phrase*/)
  webkit_uri_scheme_response_set_status: {
    args: [FFIType.pointer, FFIType.u32, FFIType.pointer],
    returns: FFIType.void,
  },
  webkit_uri_scheme_response_set_content_type: {
    args: [FFIType.pointer, FFIType.cstring],
    returns: FFIType.void,
  },
  // Takes ownership of the SoupMessageHeaders: never free them after.
  webkit_uri_scheme_response_set_http_headers: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  webkit_uri_scheme_request_finish_with_response: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
} as const;

export const loadWebKitUriSchemeFFI = libraryAccessor('linux', 'loadWebKitUriSchemeFFI()', () =>
  dlopenLinux(LIBWEBKITGTK_PATH, WEBKIT_URI_SCHEME_FFI_SYMBOLS),
);
