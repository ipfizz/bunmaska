import { CString, JSCallback, type Pointer, ptr } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { createLogger } from '../../../common/logger';
import { cstr } from '../cstr';
import type { BuiltProtocolResponse, NativeProtocol, NativeProtocolRequest } from '../native';
import { loadGioFFI } from './gio-ffi';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { drainStreamBytesAsync, realAsyncStreamReader } from './gtk-clipboard';
import {
  loadSoupFFI,
  SOUP_MESSAGE_HEADERS_ITER_SIZE,
  SOUP_MESSAGE_HEADERS_RESPONSE,
} from './soup-ffi';
import { loadWebKitUriSchemeFFI } from './webkit-uri-scheme-ffi';
import { loadWebKitGtkFFI } from './webkitgtk-ffi';

const log = createLogger('linux-uri-scheme');

const ERROR_DOMAIN = 'BunmaskaProtocol';
const ERROR_CODE_NO_HANDLER = 1;

/** Scheme thunks live for the process: WebKit keeps calling them and has no unregister. */
const retainedCallbacks = new Set<JSCallback>();
/** WebKit aborts on a duplicate registration, so each scheme registers once per process. */
const registeredSchemes = new Set<string>();

/** The request URI is transfer-none: read it, never free it. */
const requestUri = (request: Pointer): string => {
  const webkit = loadWebKitGtkFFI();
  const uriPtr = webkit.symbols.webkit_uri_scheme_request_get_uri(request);
  return uriPtr === null ? '' : new CString(uriPtr).toString();
};

/** Fail `request`: no handler matched, or the handler threw. */
const finishError = (request: Pointer): void => {
  const webkit = loadWebKitGtkFFI();
  const glib = loadGlibFFI();
  const domain = glib.symbols.g_quark_from_string(cstr(ERROR_DOMAIN));
  const error = glib.symbols.g_error_new_literal(
    domain,
    ERROR_CODE_NO_HANDLER,
    cstr('no protocol handler'),
  );
  webkit.symbols.webkit_uri_scheme_request_finish_error(request, error);
  if (error !== null) {
    glib.symbols.g_error_free(error);
  }
};

/** The request's headers, read through libsoup's iterator; a repeated header joins with `, `. */
const readHeaders = (request: Pointer): Record<string, string> => {
  const soup = loadSoupFFI().symbols;
  const headers: Record<string, string> = {};
  const soupHeaders =
    loadWebKitUriSchemeFFI().symbols.webkit_uri_scheme_request_get_http_headers(request);
  if (soupHeaders === null) {
    return headers;
  }
  const iter = new Uint8Array(SOUP_MESSAGE_HEADERS_ITER_SIZE);
  const name = new BigUint64Array(1);
  const value = new BigUint64Array(1);
  soup.soup_message_headers_iter_init(ptr(iter), soupHeaders);
  while (soup.soup_message_headers_iter_next(ptr(iter), ptr(name), ptr(value)) !== 0) {
    const key = new CString(Number(name[0]) as unknown as Pointer).toString();
    const text = new CString(Number(value[0]) as unknown as Pointer).toString();
    headers[key] = headers[key] === undefined ? text : `${headers[key]}, ${text}`;
  }
  return headers;
};

/** The request as the protocol API takes it; the body arrives through async reads (D033). */
const readRequest = async (request: Pointer): Promise<NativeProtocolRequest> => {
  const webkit = loadWebKitUriSchemeFFI().symbols;
  const method = webkit.webkit_uri_scheme_request_get_http_method(request);
  const bodyStream = webkit.webkit_uri_scheme_request_get_http_body(request);
  return {
    url: requestUri(request),
    method: method === null ? 'GET' : new CString(method).toString(),
    headers: readHeaders(request),
    ...(bodyStream !== null
      ? { body: await drainStreamBytesAsync(realAsyncStreamReader(bodyStream)) }
      : {}),
  };
};

/** Ownership: the response refs the stream and the stream the GBytes, so our refs drop here. */
const finishWithResponse = (request: Pointer, built: BuiltProtocolResponse): void => {
  const glib = loadGlibFFI().symbols;
  const gobject = loadGObjectFFI().symbols;
  const webkit = loadWebKitUriSchemeFFI().symbols;
  const soup = loadSoupFFI().symbols;

  // g_bytes_new copies, so `bytes` only needs to outlive this call.
  const bytes = built.bytes;
  const gbytes = glib.g_bytes_new(bytes.length === 0 ? null : ptr(bytes), bytes.length);
  const stream =
    gbytes === null ? null : loadGioFFI().symbols.g_memory_input_stream_new_from_bytes(gbytes);
  if (gbytes !== null) {
    glib.g_bytes_unref(gbytes);
  }
  const response =
    stream === null ? null : webkit.webkit_uri_scheme_response_new(stream, BigInt(bytes.length));
  if (stream !== null) {
    gobject.g_object_unref(stream);
  }
  if (response === null) {
    log.warn('could not build a URI-scheme response; failing the request');
    finishError(request);
    return;
  }
  webkit.webkit_uri_scheme_response_set_status(response, built.status, null);
  webkit.webkit_uri_scheme_response_set_content_type(response, cstr(built.mimeType));
  const headers = soup.soup_message_headers_new(SOUP_MESSAGE_HEADERS_RESPONSE);
  if (headers !== null) {
    for (const [name, value] of Object.entries(built.headers)) {
      soup.soup_message_headers_append(headers, cstr(name), cstr(value));
    }
    webkit.webkit_uri_scheme_response_set_http_headers(response, headers);
  }
  webkit.webkit_uri_scheme_request_finish_with_response(request, response);
  gobject.g_object_unref(response);
};

/**
 * @internal Answers later, so the request is ref'd until then. Finishing one whose page went
 * away is safe in WebKitGTK (unlike WKURLSchemeTask): its stopped task ignores the answer.
 */
export const handleUriSchemeRequest = (
  request: Pointer,
  dispatch: NativeProtocol['dispatch'],
): void => {
  const gobject = loadGObjectFFI().symbols;
  try {
    gobject.g_object_ref(request);
  } catch (caught) {
    log.warn('uri-scheme request could not be kept; finishing with an error', caught);
    finishError(request);
    return;
  }
  const answer = async (): Promise<void> => {
    const built = await dispatch(await readRequest(request));
    if (built === undefined) {
      finishError(request);
    } else {
      finishWithResponse(request, built);
    }
  };
  answer()
    .catch((caught: unknown) => {
      log.warn('uri-scheme request handler threw; finishing with an error', caught);
      try {
        finishError(request);
      } catch (finishFailed) {
        log.warn('finishing the uri-scheme request with an error threw', finishFailed);
      }
    })
    .finally(() => gobject.g_object_unref(request));
};

/** `WebKitURISchemeRequestCallback`: `(request, user_data) -> void`. */
export const URI_SCHEME_CB_DEF = { args: ['ptr', 'ptr'], returns: 'void' } as const;

const makeUriSchemeCallback = (dispatch: NativeProtocol['dispatch']): JSCallback =>
  new JSCallback((request: Pointer, _userData: Pointer): void => {
    handleUriSchemeRequest(request, dispatch);
  }, URI_SCHEME_CB_DEF);

const contextFor = (view: Pointer | null): Pointer | null => {
  const webkit = loadWebKitGtkFFI();
  if (view === null) {
    return webkit.symbols.webkit_web_context_get_default();
  }
  return webkit.symbols.webkit_web_view_get_context(view);
};

/** Register `scheme` on `view`'s context (the default one when null); idempotent per scheme. */
export const registerUriScheme = (
  scheme: string,
  view: Pointer | null,
  dispatch: NativeProtocol['dispatch'],
): void => {
  if (registeredSchemes.has(scheme)) {
    return;
  }
  const context = contextFor(view);
  if (context === null) {
    log.warn(`could not resolve a WebKit context to register scheme '${scheme}'`);
    return;
  }
  const webkit = loadWebKitGtkFFI();
  const callback = makeUriSchemeCallback(dispatch);
  if (callback.ptr === null) {
    callback.close();
    throw new FFIError(`failed to allocate a URI-scheme callback thunk for '${scheme}'`);
  }
  retainedCallbacks.add(callback);
  webkit.symbols.webkit_web_context_register_uri_scheme(
    context,
    cstr(scheme),
    callback.ptr,
    null,
    null,
  );
  registeredSchemes.add(scheme);
};

/** Wire every `protocol.handle` scheme; call before the view's first load. */
export const registerAllSchemes = (view: Pointer | null, protocol?: NativeProtocol): void => {
  if (protocol === undefined) {
    return;
  }
  for (const scheme of protocol.schemes) {
    registerUriScheme(scheme, view, protocol.dispatch);
  }
};
