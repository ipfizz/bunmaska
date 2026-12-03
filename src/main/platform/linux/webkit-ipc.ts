import { CString, type Pointer, read } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { cstr } from '../cstr';
import { DOM_READY_HANDLER_NAME } from '../dom-ready';
import { dispatchScript, IPC_HANDLER_NAME, PRELOAD_WORLD_NAME } from '../web-scripts';
import { runAsyncReady } from './gasync';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI, loadGObjectNewPair } from './gobject-ffi';
import { makeScriptMessageCallback, SignalRegistry } from './gtk-signals';
import { loadJscFFI } from './jsc-ffi';
import {
  loadWebKitGtkFFI,
  WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
  WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START,
} from './webkitgtk-ffi';

const SIGNAL = `script-message-received::${IPC_HANDLER_NAME}`;

/** A web view wired for IPC, plus the manager and the signal registry to retain. */
export type WiredWebView = {
  readonly view: Pointer;
  readonly ucm: Pointer;
  readonly registry: SignalRegistry;
};

export type WebViewIpcOptions = {
  /** In injection order, from `injectedScripts`. */
  readonly scripts: { readonly isolated: readonly string[]; readonly page: readonly string[] };
  readonly onMessage: (json: string) => void;
  readonly onDomReady: () => void;
  /** The opener of a window.open popup: WebKit requires the new view to be related to it. */
  readonly relatedView?: Pointer;
};

const requirePointer = (ptr: Pointer | null, what: string): Pointer => {
  if (ptr === null) {
    throw new FFIError(`WebKitGTK returned a NULL pointer for ${what}`);
  }
  return ptr;
};

/** Add `source` to the isolated `BunmaskaPreload` world at document-start. */
const addUserScript = (ucm: Pointer, source: string): void => {
  const webkit = loadWebKitGtkFFI();
  const script = requirePointer(
    webkit.symbols.webkit_user_script_new_for_world(
      cstr(source),
      WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
      WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START,
      cstr(PRELOAD_WORLD_NAME),
      null,
      null,
    ),
    'user_script',
  );
  webkit.symbols.webkit_user_content_manager_add_script(ucm, script);
  webkit.symbols.webkit_user_script_unref(script);
};

const addPageWorldScript = (ucm: Pointer, source: string): void => {
  const webkit = loadWebKitGtkFFI();
  const script = requirePointer(
    webkit.symbols.webkit_user_script_new(
      cstr(source),
      WEBKIT_USER_CONTENT_INJECT_TOP_FRAME,
      WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START,
      null,
      null,
    ),
    'user_script',
  );
  webkit.symbols.webkit_user_content_manager_add_script(ucm, script);
  webkit.symbols.webkit_user_script_unref(script);
};

/**
 * The user-content-manager is construct-only, so it is fully wired before
 * `g_object_new`, whose varargs MUST end in a real NULL. Each
 * `script-message-received::` signal is connected BEFORE its handler is
 * registered (documented race).
 */
export const createWebViewWithIpc = (options: WebViewIpcOptions): WiredWebView => {
  const webkit = loadWebKitGtkFFI();
  const gobject = loadGObjectFFI();
  const registry = new SignalRegistry();

  const ucm = requirePointer(
    webkit.symbols.webkit_user_content_manager_new(),
    'user_content_manager',
  );

  const callback = makeScriptMessageCallback(options.onMessage);
  registry.connect(ucm, SIGNAL, callback);

  // Isolated world only: page scripts must never reach the `bunmaska` handler.
  webkit.symbols.webkit_user_content_manager_register_script_message_handler(
    ucm,
    cstr(IPC_HANDLER_NAME),
    cstr(PRELOAD_WORLD_NAME),
  );

  registry.connect(
    ucm,
    `script-message-received::${DOM_READY_HANDLER_NAME}`,
    makeScriptMessageCallback(() => options.onDomReady()),
  );
  // Isolated world: WebKitGTK names no posting frame, and any iframe reaches a page-world handler.
  webkit.symbols.webkit_user_content_manager_register_script_message_handler(
    ucm,
    cstr(DOM_READY_HANDLER_NAME),
    cstr(PRELOAD_WORLD_NAME),
  );

  for (const source of options.scripts.isolated) {
    addUserScript(ucm, source);
  }
  for (const source of options.scripts.page) {
    addPageWorldScript(ucm, source);
  }

  const type = webkit.symbols.webkit_web_view_get_type();
  const view = requirePointer(
    options.relatedView === undefined
      ? gobject.symbols.g_object_new(type, cstr('user-content-manager'), ucm, null)
      : loadGObjectNewPair().symbols.g_object_new(
          type,
          cstr('user-content-manager'),
          ucm,
          cstr('related-view'),
          options.relatedView,
          null,
        ),
    'web_view',
  );

  return { view, ucm, registry };
};

/** Fire-and-forget into the ISOLATED world, where `__bunmaska._dispatch` lives (not the page world). */
export const sendToRenderer = (view: Pointer, envelopeJson: string): void => {
  const webkit = loadWebKitGtkFFI();
  webkit.symbols.webkit_web_view_evaluate_javascript(
    view,
    cstr(dispatchScript(envelopeJson)),
    -1n,
    cstr(PRELOAD_WORLD_NAME),
    null,
    null,
    null,
    null,
  );
};

/** A `*_finish` call's JSCValue, unreffed after `use`; its GError becomes the rejection. */
const finishJsValue = <T>(
  finish: (result: Pointer, errorOut: BigUint64Array) => Pointer | null,
  result: Pointer,
  use: (value: Pointer) => T,
): T => {
  const errorOut = new BigUint64Array(1);
  const value = finish(result, errorOut);
  const error = errorOut[0] ?? 0n;
  if (error !== 0n) {
    // GError { GQuark domain @0; gint code @4; gchar *message @8 }.
    const message = read.ptr(error, 8);
    const text =
      message === 0 ? 'executeJavaScript failed' : new CString(message as Pointer).toString();
    loadGlibFFI().symbols.g_error_free(error);
    throw new Error(text);
  }
  if (value === null) {
    throw new Error('executeJavaScript failed: no result');
  }
  try {
    return use(value);
  } finally {
    loadGObjectFFI().symbols.g_object_unref(value);
  }
};

/** A transfer-full `char*` from JavaScriptCoreGTK, freed once read. */
const takeString = (pointer: Pointer | null): string | undefined => {
  if (pointer === null) {
    return undefined;
  }
  const text = new CString(pointer).toString();
  loadGlibFFI().symbols.g_free(pointer);
  return text;
};

/** Calls `body` as an async function in the page world (world_name NULL); resolves to its string. */
export const callAsyncInPageWorld = (view: Pointer, body: string): Promise<string> => {
  const webkit = loadWebKitGtkFFI().symbols;
  return runAsyncReady(
    (callback) =>
      webkit.webkit_web_view_call_async_javascript_function(
        view,
        cstr(body),
        -1n,
        null,
        null,
        null,
        null,
        callback,
        null,
      ),
    (result) =>
      finishJsValue(
        (r, errorOut) =>
          webkit.webkit_web_view_call_async_javascript_function_finish(view, r, errorOut),
        result,
        (value) => takeString(loadJscFFI().symbols.jsc_value_to_string(value)) ?? '{}',
      ),
  );
};

/** Runs `program` as a classic script in the page world; resolves to its completion value. */
export const evaluateInPageWorld = (view: Pointer, program: string): Promise<unknown> => {
  const webkit = loadWebKitGtkFFI().symbols;
  return runAsyncReady(
    (callback) =>
      webkit.webkit_web_view_evaluate_javascript(
        view,
        cstr(program),
        -1n,
        null,
        null,
        null,
        callback,
        null,
      ),
    (result) =>
      finishJsValue(
        (r, errorOut) => webkit.webkit_web_view_evaluate_javascript_finish(view, r, errorOut),
        result,
        (value) => {
          const jsc = loadJscFFI().symbols;
          if (jsc.jsc_value_is_undefined(value) !== 0) {
            return undefined;
          }
          const json = takeString(jsc.jsc_value_to_json(value, 0));
          return json === undefined ? undefined : JSON.parse(json);
        },
      ),
  );
};
