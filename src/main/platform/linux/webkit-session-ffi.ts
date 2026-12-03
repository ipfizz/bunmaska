import { FFIType } from 'bun:ffi';
import { libraryAccessor } from '../library-accessor';
import { dlopenLinux } from './glib-ffi';
import { LIBWEBKITGTK_PATH } from './webkitgtk-ffi';

/** The default network session's cookie and website-data managers, and printing. */
export const WEBKIT_SESSION_FFI_SYMBOLS = {
  // () -> WebKitNetworkSession* (transfer-none).
  webkit_network_session_get_default: {
    args: [],
    returns: FFIType.pointer,
  },
  // (WebKitNetworkSession*) -> WebKitCookieManager* (transfer-none).
  webkit_network_session_get_cookie_manager: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (manager, cancellable /*null*/, GAsyncReadyCallback, user_data /*null*/) -> void.
  // WebKitGTK 2.42+, and Bun resolves the whole table at dlopen: this sets the table's floor.
  webkit_cookie_manager_get_all_cookies: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (manager, GAsyncResult*, GError** /*null ok*/) -> GList* of SoupCookie*
  // (transfer-FULL: soup_cookie_free each node's data, then g_list_free the list).
  webkit_cookie_manager_get_all_cookies_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (manager, SoupCookie* /*NOT consumed - caller frees after the finish*/,
  //  cancellable /*null*/, GAsyncReadyCallback, user_data /*null*/) -> void.
  webkit_cookie_manager_add_cookie: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  // (manager, GAsyncResult*, GError** /*null ok*/) -> gboolean (i32).
  webkit_cookie_manager_add_cookie_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.i32,
  },
  // Same shape as add_cookie; matches on the cookie's name+domain+path.
  webkit_cookie_manager_delete_cookie: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  webkit_cookie_manager_delete_cookie_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.i32,
  },
  webkit_print_operation_new: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  webkit_print_operation_set_print_settings: {
    args: [FFIType.pointer, FFIType.pointer],
    returns: FFIType.void,
  },
  webkit_print_operation_print: {
    args: [FFIType.pointer],
    returns: FFIType.void,
  },
  webkit_network_session_get_website_data_manager: {
    args: [FFIType.pointer],
    returns: FFIType.pointer,
  },
  // (manager, types:guint, timespan:gint64, cancellable, callback, user_data)
  webkit_website_data_manager_clear: {
    args: [
      FFIType.pointer,
      FFIType.u32,
      FFIType.i64,
      FFIType.pointer,
      FFIType.pointer,
      FFIType.pointer,
    ],
    returns: FFIType.void,
  },
  webkit_website_data_manager_clear_finish: {
    args: [FFIType.pointer, FFIType.pointer, FFIType.pointer],
    returns: FFIType.i32,
  },
} as const;

export const loadWebKitSessionFFI = libraryAccessor('linux', 'loadWebKitSessionFFI()', () =>
  dlopenLinux(LIBWEBKITGTK_PATH, WEBKIT_SESSION_FFI_SYMBOLS),
);
