import type { NativeWindowOptions } from '../native';
import { IPC_HANDLER_NAME, injectedScripts, PRELOAD_WORLD_NAME } from '../web-scripts';
import { WINDOW_HANDLER_NAME } from '../window-controls';

/** The isolated world's binding for IPC envelopes. */
export const BINDING = '__bunmaskaPost';
/** The isolated world's binding for the page's window.close(). */
export const CLOSE_BINDING = '__bunmaskaClose';
/** The isolated world's binding for a frameless page's press on a drag region. */
export const WINDOW_BINDING = '__bunmaskaWindow';
const CLOSE_EVENT = '__bunmaska_close';

/**
 * Chromium has no WKScriptMessageHandler: the isolated world gets a CDP binding instead,
 * behind the `webkit.messageHandlers` shape the shared bootstrap captures, so it runs first.
 */
const BINDING_SHIM = `(function(){var g=globalThis;g.webkit={messageHandlers:{${IPC_HANDLER_NAME}:{postMessage:function(s){g.${BINDING}(s);}},${WINDOW_HANDLER_NAME}:{postMessage:function(s){g.${WINDOW_BINDING}(s);}}}};})();`;

/**
 * Blink marks a page closing at its first window.close(), so after a `close` listener's veto every
 * later call would do nothing: the page's close() asks main through the bridge instead, each time.
 */
const CLOSE_PAGE = `var d = document, E = CustomEvent, send = EventTarget.prototype.dispatchEvent;
window.close = function close() { send.call(d, new E(${JSON.stringify(CLOSE_EVENT)})); };`;
const CLOSE_ISOLATED = `var g = globalThis;
var close = function () { g.${CLOSE_BINDING}(''); };
document.addEventListener(${JSON.stringify(CLOSE_EVENT)}, close);
g.close = close;`;

/**
 * CDP runs a document-start script in every frame, so each returns at once in a sub-frame: the
 * preload and bridge are main-frame only, as Electron's `nodeIntegrationInSubFrames: false`.
 */
const topFrameOnly = (source: string): string =>
  `(function () {\nif (window !== window.top) { return; }\n${source}\n})();`;

/**
 * Each script is its own registration, in order, so a preload's syntax error cannot take the
 * bridge down with it. `dom-ready` comes from CDP, so no notifier is injected.
 */
export const documentScripts = (
  options: NativeWindowOptions,
): ReadonlyArray<{ readonly source: string; readonly worldName?: string }> => {
  const scripts = injectedScripts({
    preloadScript: options.preloadScript,
    frame: options.frame,
    domReadyWorld: 'none',
    // Blink parses -webkit-app-region but CEF moves no window for it: the page reports presses.
    isolatedDrag: true,
  });
  return [
    ...[BINDING_SHIM, CLOSE_ISOLATED, ...scripts.isolated].map((source) => ({
      source: topFrameOnly(source),
      worldName: PRELOAD_WORLD_NAME,
    })),
    ...[CLOSE_PAGE, ...scripts.page].map((source) => ({ source: topFrameOnly(source) })),
  ];
};

/** `data:` URL for {@link CefWebContents.loadHTML}; a base URL becomes a `<base>` element. */
export const htmlDataUrl = (html: string, baseUrl?: string): string => {
  const base =
    baseUrl !== undefined && baseUrl.length > 0
      ? `<base href="${baseUrl.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`
      : '';
  return `data:text/html;charset=utf-8;base64,${Buffer.from(base + html).toString('base64')}`;
};
