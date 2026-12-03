import { DOM_READY_HANDLER_NAME } from '../dom-ready';
import type { NativeWindowOptions } from '../native';
import { IPC_HANDLER_NAME, injectedScripts, PRELOAD_WORLD_NAME } from '../web-scripts';
import { WINDOW_HANDLER_NAME } from '../window-controls';
import { getContentWorld, pageWorld } from './cocoa-content-world';
import { startWindowDrag } from './cocoa-frameless-window';
import { nsString } from './cocoa-foundation';
import { observeKeyPath } from './cocoa-key-value-observer';
import {
  msgSendI64,
  msgSendInitWithFrameConfig,
  msgSendPtr,
  msgSendPtr3,
  msgSendPtrI64U8Ptr,
  msgSendPtrPtr,
  msgSendPtrReturnsU8,
} from './cocoa-msgsend-variants';
import { createNavigationDelegate } from './cocoa-navigation-delegate';
import { cocoa } from './cocoa-runtime';
import { createScriptMessageHandler } from './cocoa-script-message-handler';
import { createUIDelegate } from './cocoa-ui-delegate';
import { MacOSWebContents, type PopupBuilder } from './cocoa-web-contents';
import { createConfiguration } from './cocoa-webkit-config';
import { contentSize } from './cocoa-window-geometry';
import { createMacOSWindow, type MacOSViewHost } from './cocoa-window-host';
import type { Handle } from './objc';

const WK_INJECTION_TIME_AT_DOCUMENT_START = 0n;
/** `NSViewWidthSizable | NSViewHeightSizable`. */
const NS_VIEW_SIZES_WITH_SUPERVIEW = 18n;
/** Electron runs preloads in the main frame only; an iframe must never get the bridge. */
const FOR_MAIN_FRAME_ONLY = 1;

type MessageRoute = { readonly name: string; readonly onMessage: (body: string) => void };

/** Adds a handler per route in `world`; the returned function removes and frees them. */
const addMessageHandlers = (
  controller: Handle,
  world: Handle,
  routes: readonly MessageRoute[],
): (() => void) => {
  const rt = cocoa();
  const added = routes.map((route) => {
    const handler = createScriptMessageHandler(route.onMessage);
    msgSendPtr3(
      controller,
      rt.selectors.get('addScriptMessageHandler:contentWorld:name:'),
      handler.handle,
      world,
      nsString(route.name),
    );
    return { name: route.name, handler };
  });
  return () => {
    for (const { name, handler } of added) {
      msgSendPtrPtr(
        controller,
        rt.selectors.get('removeScriptMessageHandlerForName:contentWorld:'),
        nsString(name),
        world,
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

const isDrag = (json: string): boolean => {
  try {
    return (JSON.parse(json) as { op?: unknown }).op === 'drag';
  } catch {
    return false;
  }
};

/** Ends element fullscreen and picture-in-picture at once (macOS 12+). */
const closeMediaPresentations = (webview: Handle): void => {
  const rt = cocoa();
  const close = rt.selectors.get('closeAllMediaPresentationsWithCompletionHandler:');
  if (msgSendPtrReturnsU8(webview, rt.selectors.get('respondsToSelector:'), close) === 1) {
    msgSendPtr(webview, close, 0n);
  }
};

type ContentsRef = () => MacOSWebContents | undefined;

/** The isolated world's message handlers and every document-start script; returns the handlers' removal. */
const installBridge = (
  window: Handle,
  controller: Handle,
  options: NativeWindowOptions,
  contents: ContentsRef,
): (() => void) => {
  // The bridge, the preload and every handler live in an isolated world, out of page scripts' reach.
  const isolatedWorld = getContentWorld(PRELOAD_WORLD_NAME);
  const removeHandlers = addMessageHandlers(controller, isolatedWorld, [
    {
      name: IPC_HANDLER_NAME,
      onMessage: (envelopeJson) => contents()?.deliverRendererEnvelope(envelopeJson),
    },
    {
      name: DOM_READY_HANDLER_NAME,
      onMessage: () => contents()?.deliverNavigation({ type: 'dom-ready' }),
    },
    // WKWebView ignores -webkit-app-region, so a frameless window's page reports its drags.
    ...(options.frame === false
      ? [
          {
            name: WINDOW_HANDLER_NAME,
            onMessage: (op: string) => isDrag(op) && startWindowDrag(window),
          },
        ]
      : []),
  ]);
  addUserScripts(
    controller,
    injectedScripts({
      preloadScript: options.preloadScript,
      frame: options.frame,
      domReadyWorld: 'isolated',
      isolatedDrag: true,
    }),
    isolatedWorld,
  );
  return removeHandlers;
};

/** The view's navigation and UI delegates and its title observer, routed to `contents`. */
const routeViewEvents = (
  webview: Handle,
  options: NativeWindowOptions,
  requestClose: () => void,
  contents: ContentsRef,
): { readonly stopObserving: () => void; readonly dispose: () => void } => {
  const rt = cocoa();
  const navigationDelegate = createNavigationDelegate(
    (event) => contents()?.deliverNavigation(event),
    {
      allows: (url) => contents()?.allowsNavigation(url) ?? true,
      servedSchemes: options.protocol?.schemes ?? [],
    },
  );
  msgSendPtr(webview, rt.selectors.get('setNavigationDelegate:'), navigationDelegate.handle);
  const titleObservation = observeKeyPath(webview, 'title', () => {
    const view = contents();
    view?.deliverNavigation({ type: 'page-title-updated', title: view.getTitle() });
  });
  const uiDelegate = createUIDelegate({
    onWindowOpen: (request, popupConfiguration) =>
      contents()?.deliverWindowOpen(request, popupConfiguration) ?? 0n,
    onClose: requestClose,
    onPermissionRequest: (request, decide) => {
      const view = contents();
      if (view === undefined) {
        decide(undefined);
      } else {
        view.deliverPermissionRequest(request, decide);
      }
    },
  });
  msgSendPtr(webview, rt.selectors.get('setUIDelegate:'), uiDelegate.handle);
  return {
    stopObserving: () => titleObservation.dispose(),
    dispose: () => {
      navigationDelegate.dispose();
      uiDelegate.dispose();
    },
  };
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
  const removeHandlers = installBridge(
    window,
    rt.msgSend(configuration, rt.selectors.get('userContentController')),
    options,
    () => contents,
  );

  const { width, height } = contentSize(window);
  const webview = msgSendInitWithFrameConfig(
    rt.msgSend(rt.classes.get('WKWebView'), rt.selectors.get('alloc')),
    rt.selectors.get('initWithFrame:configuration:'),
    [0, 0, width, height],
    configuration,
  );
  // The web view copies the configuration; the copy shares its user content controller.
  rt.msgSend(configuration, rt.selectors.get('release'));
  contents = new MacOSWebContents(webview, getContentWorld(PRELOAD_WORLD_NAME), buildPopup);
  const events = routeViewEvents(webview, options, requestClose, () => contents);

  // Inside the window's content view, never as it: leaving element fullscreen, WebKit puts the
  // view back in its old superview, which for a content view is the frame view (nil contentView,
  // and the page stops resizing with the window).
  msgSendI64(webview, rt.selectors.get('setAutoresizingMask:'), NS_VIEW_SIZES_WITH_SUPERVIEW);
  msgSendPtr(
    rt.msgSend(window, rt.selectors.get('contentView')),
    rt.selectors.get('addSubview:'),
    webview,
  );

  return {
    contents,
    webView: webview,
    teardown: () => {
      // A fullscreen element lives in WebKit's own window, which would outlive this one.
      closeMediaPresentations(webview);
      removeHandlers();
      events.stopObserving();
      contents?.markClosed();
    },
    release: () => {
      events.dispose();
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
