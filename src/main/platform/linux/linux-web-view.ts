import type { Pointer } from 'bun:ffi';
import type { NativeNavigationEvent, NativeWindowOptions } from '../native';
import { injectedScripts } from '../web-scripts';
import { WINDOW_HANDLER_NAME } from '../window-controls';
import { GTK_TRUE } from './gtk-ffi';
import {
  makeCreateCallback,
  makeLoadCallbacks,
  makeNoContextMenuCallback,
  makeNoPrintDialogCallback,
  makeNotifyCallback,
  makeWebViewCloseCallback,
} from './gtk-signals';
import { runWindowOp } from './linux-frameless';
import { addIsolatedMessageHandler, createWebViewWithIpc, type WiredWebView } from './webkit-ipc';
import { registerAllSchemes } from './webkit-uri-scheme';
import { loadWebKitGtkFFI } from './webkitgtk-ffi';

export type WebViewOptions = Pick<NativeWindowOptions, 'preloadScript' | 'frame' | 'protocol'>;

/** What a web view reports to the web contents that owns it. */
export type WebViewEvents = {
  readonly onMessage: (json: string) => void;
  readonly onDomReady: () => void;
  readonly onNavigation: (event: NativeNavigationEvent) => void;
  /** `window.open`: the popup's view, or NULL to refuse it. */
  readonly onWindowOpen: (url: string) => Pointer | null;
  /** The page called `window.close()`. */
  readonly onCloseRequest: () => void;
  readonly onTitleChanged: () => void;
};

/** A WebKitGTK view with the bridge, the app's schemes and the signals a web contents follows. */
export const createLinuxWebView = (
  options: WebViewOptions,
  events: WebViewEvents,
  relatedView?: Pointer,
): WiredWebView => {
  const wired = createWebViewWithIpc({
    scripts: injectedScripts({
      preloadScript: options.preloadScript,
      frame: options.frame,
      domReadyWorld: 'isolated',
      isolatedDrag: true,
      resizeEdges: true,
    }),
    onMessage: events.onMessage,
    onDomReady: events.onDomReady,
    ...(relatedView === undefined ? {} : { relatedView }),
  });
  const { view, ucm, registry } = wired;
  if (options.frame === false) {
    // WebKitGTK ignores -webkit-app-region, so a frameless window's page reports its presses.
    addIsolatedMessageHandler(ucm, registry, WINDOW_HANDLER_NAME, (json) =>
      runWindowOp(view, json),
    );
  }
  registerAllSchemes(view, options.protocol);
  const webkit = loadWebKitGtkFFI();
  const settings = webkit.symbols.webkit_web_view_get_settings(view);
  // Developer extras stay off until openDevTools: they put Inspect Element in the page's menu.
  // Electron's default file:// privileges; universal access (CORS for http too) stays off.
  webkit.symbols.webkit_settings_set_allow_file_access_from_file_urls(settings, GTK_TRUE);
  registry.connect(view, 'context-menu', makeNoContextMenuCallback());
  registry.connect(view, 'print', makeNoPrintDialogCallback());
  const load = makeLoadCallbacks(events.onNavigation);
  registry.connect(view, 'load-changed', load.changed);
  registry.connect(view, 'load-failed', load.failed);
  registry.connect(view, 'create', makeCreateCallback(events.onWindowOpen));
  registry.connect(view, 'close', makeWebViewCloseCallback(events.onCloseRequest));
  registry.connect(view, 'notify::title', makeNotifyCallback(events.onTitleChanged));
  return wired;
};
