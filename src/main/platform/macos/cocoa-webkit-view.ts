import { DOM_READY_HANDLER_NAME } from '../dom-ready';
import type { NativeWindowOptions } from '../native';
import { IPC_HANDLER_NAME, injectedScripts, PRELOAD_WORLD_NAME } from '../web-scripts';
import { getContentWorld, pageWorld } from './cocoa-content-world';
import { nsString } from './cocoa-foundation';
import { observeKeyPath } from './cocoa-key-value-observer';
import {
  msgSendInitWithFrameConfig,
  msgSendPtr,
  msgSendPtr3,
  msgSendPtrI64U8Ptr,
  msgSendPtrPtr,
} from './cocoa-msgsend-variants';
import { createNavigationDelegate } from './cocoa-navigation-delegate';
import { cocoa } from './cocoa-runtime';
import { createScriptMessageHandler } from './cocoa-script-message-handler';
import { createUIDelegate } from './cocoa-ui-delegate';
import { MacOSWebContents, type PopupBuilder } from './cocoa-web-contents';
import { createConfiguration } from './cocoa-webkit-config';
import { createMacOSWindow, type MacOSViewHost } from './cocoa-window-host';
import type { Handle } from './objc';

const WK_INJECTION_TIME_AT_DOCUMENT_START = 0n;
/** Electron runs preloads in the main frame only; an iframe must never get the bridge. */
const FOR_MAIN_FRAME_ONLY = 1;

/** A script message handler; `world` is read at each use (the page world is autoreleased). */
type MessageRoute = {
  readonly name: string;
  readonly world: () => Handle;
  readonly onMessage: (body: string) => void;
};

/** Adds a handler per route to `controller`; the returned function removes and frees them. */
const addMessageHandlers = (controller: Handle, routes: readonly MessageRoute[]): (() => void) => {
  const rt = cocoa();
  const added = routes.map((route) => {
    const handler = createScriptMessageHandler(route.onMessage);
    msgSendPtr3(
      controller,
      rt.selectors.get('addScriptMessageHandler:contentWorld:name:'),
      handler.handle,
      route.world(),
      nsString(route.name),
    );
    return { route, handler };
  });
  return () => {
    for (const { route, handler } of added) {
      msgSendPtrPtr(
        controller,
        rt.selectors.get('removeScriptMessageHandlerForName:contentWorld:'),
        nsString(route.name),
        route.world(),
      );
      handler.dispose();
    }
  };
};

const addUserScripts = (
  controller: Handle,
  scripts: { readonly isolated: readonly string[]; readonly page: readonly string[] },
  isolatedWorld: Handle,
): void => {
  const rt = cocoa();
  const add = (source: string, world: Handle): void => {
    const userScript = msgSendPtrI64U8Ptr(
      rt.msgSend(rt.classes.get('WKUserScript'), rt.selectors.get('alloc')),
      rt.selectors.get('initWithSource:injectionTime:forMainFrameOnly:inContentWorld:'),
      nsString(source),
      WK_INJECTION_TIME_AT_DOCUMENT_START,
      FOR_MAIN_FRAME_ONLY,
      world,
    );
    msgSendPtr(controller, rt.selectors.get('addUserScript:'), userScript);
    rt.msgSend(userScript, rt.selectors.get('release'));
  };
  for (const source of scripts.isolated) {
    add(source, isolatedWorld);
  }
  for (const source of scripts.page) {
    add(source, pageWorld());
  }
};

/** `popup` is the configuration WebKit passed for a window.open; the view must be built from it. */
export const attachWebKitView = (
  window: Handle,
  options: NativeWindowOptions,
  requestClose: () => void,
  popup?: Handle,
): MacOSViewHost & { readonly webView: Handle } => {
  const rt = cocoa();
  const configuration = createConfiguration(options, popup);

  // The handlers exist before the web view, so they reach its contents late-bound.
  let contents: MacOSWebContents | undefined;
  const userContentController = rt.msgSend(
    configuration,
    rt.selectors.get('userContentController'),
  );

  // The bridge and preload run in an isolated world, invisible to page scripts.
  const isolatedWorld = getContentWorld(PRELOAD_WORLD_NAME);
  const removeHandlers = addMessageHandlers(userContentController, [
    // Only the isolated world can reach the bridge's handler.
    {
      name: IPC_HANDLER_NAME,
      world: () => isolatedWorld,
      onMessage: (envelopeJson) => contents?.deliverRendererEnvelope(envelopeJson),
    },
    // The page world's DOMContentLoaded surfaces Electron's dom-ready.
    {
      name: DOM_READY_HANDLER_NAME,
      world: pageWorld,
      onMessage: () => contents?.deliverNavigation({ type: 'dom-ready' }),
    },
  ]);
  addUserScripts(
    userContentController,
    injectedScripts({
      preloadScript: options.preloadScript,
      frame: options.frame,
      domReadyWorld: 'page',
    }),
    isolatedWorld,
  );

  const webview = msgSendInitWithFrameConfig(
    rt.msgSend(rt.classes.get('WKWebView'), rt.selectors.get('alloc')),
    rt.selectors.get('initWithFrame:configuration:'),
    [0, 0, options.width, options.height],
    configuration,
  );
  // The web view copies the configuration; the copy shares its user content controller.
  rt.msgSend(configuration, rt.selectors.get('release'));
  contents = new MacOSWebContents(webview, isolatedWorld, buildPopup);

  const navigationDelegate = createNavigationDelegate(
    (event) => contents?.deliverNavigation(event),
    {
      allows: (url) => contents?.allowsNavigation(url) ?? true,
      servedSchemes: options.protocol?.schemes ?? [],
    },
  );
  msgSendPtr(webview, rt.selectors.get('setNavigationDelegate:'), navigationDelegate.handle);
  const titleObservation = observeKeyPath(webview, 'title', () =>
    contents?.deliverNavigation({ type: 'page-title-updated', title: contents.getTitle() }),
  );

  const uiDelegate = createUIDelegate({
    onWindowOpen: (request, popupConfiguration) =>
      contents?.deliverWindowOpen(request, popupConfiguration) ?? 0n,
    onClose: requestClose,
    onPermissionRequest: (request, decide) =>
      contents === undefined
        ? decide(undefined)
        : contents.deliverPermissionRequest(request, decide),
  });
  msgSendPtr(webview, rt.selectors.get('setUIDelegate:'), uiDelegate.handle);

  msgSendPtr(window, rt.selectors.get('setContentView:'), webview);

  return {
    contents,
    webView: webview,
    teardown: () => {
      removeHandlers();
      titleObservation.dispose();
      contents?.markClosed();
    },
    release: () => {
      navigationDelegate.dispose();
      uiDelegate.dispose();
      cocoa().msgSend(webview, rt.selectors.get('release'));
    },
  };
};

const buildPopup: PopupBuilder = (options, configuration) => {
  let view: Handle = 0n;
  const window = createMacOSWindow(options, (host, viewOptions, requestClose) => {
    const attached = attachWebKitView(host, viewOptions, requestClose, configuration);
    view = attached.webView;
    return attached;
  });
  return { window, view };
};
