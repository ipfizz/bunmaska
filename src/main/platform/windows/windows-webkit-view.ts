import type { JSCallback, Pointer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import type { NativeInputEvent, NativeNavigationEvent } from '../native';
import { wkRelease, wkString, wkUrl, wkUrlToJs } from './webkit-string';
import { loadOptionalWebKit2, loadWebKit2 } from './webkit2-ffi';
import { SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOZORDER } from './win32-constants';
import { loadUser32 } from './win32-ffi';
import { nativeEvaluation } from './windows-evaluate';
import { deliverWindowsInputEvent, heldButtonsAfter } from './windows-input';
import { createNativeChildHost, ensureOleInitialized } from './windows-native-window';
import { setupNavigationClient } from './windows-navigation-client';
import { clearTitleClient, copyPageTitle, setupTitleClient } from './windows-page-state';
import { windowScale } from './windows-screen';
import { createUserContent, type ScriptMessageHandler } from './windows-user-content';
import { shareEngineContext } from './windows-web-context';
import { clearUIClient, setupUIClient, type UIClientSinks } from './windows-ui-client';

export type { ScriptMessageHandler } from './windows-user-content';

// D043: the view's host must be a native-WndProc child; WebKit's re-entrant message flood
// kills a JSCallback WndProc.

/** Never closed (D043: closing one mid-teardown is a use-after-free); dispose empties its sinks. */
const retainedTrampolines: JSCallback[] = [];

export interface WebViewOptions {
  /** Parent window handle (the owning native window) to host the view inside. */
  readonly hwnd: bigint;
  readonly width: number;
  readonly height: number;
  /** Sources injected at document-start, in order, in the main frame only. */
  readonly userScripts: readonly string[];
  /** Renderer->main message handlers, keyed by their `messageHandlers` name. */
  readonly messageHandlers: readonly ScriptMessageHandler[];
  /** Navigation lifecycle sink (did-start/commit/finish/fail). */
  readonly onNavigationEvent?: (event: NativeNavigationEvent) => void;
  /** The page's `window.close()` and `window.open` (see {@link UIClientSinks}). */
  readonly onClose?: () => void;
  readonly onCreateNewPage?: (configuration: Pointer, url: string) => Pointer | null;
  /** A popup's configuration from createNewPage: it carries the opener, so the view uses it. */
  readonly configuration?: Pointer;
}

/** What the process-lifetime trampolines call; dispose empties it so they pin no closed window. */
type TrampolineSinks = {
  readonly messages: Map<string, (body: string) => void>;
  navigation: ((event: NativeNavigationEvent) => void) | undefined;
  readonly ui: UIClientSinks;
};

/** A live WebKit view + its retained FFI resources. */
export class WindowsWebView {
  readonly #view: Pointer;
  readonly #page: Pointer;
  readonly #hostWindow: bigint;
  readonly #retainedController: Pointer;
  readonly #callbacks: JSCallback[];
  readonly #sinks: TrampolineSinks;
  #disposed = false;
  #heldButtons = 0;

  private constructor(
    view: Pointer,
    page: Pointer,
    hostWindow: bigint,
    controller: Pointer,
    callbacks: JSCallback[],
    sinks: TrampolineSinks,
  ) {
    this.#view = view;
    this.#page = page;
    this.#hostWindow = hostWindow;
    this.#retainedController = controller;
    this.#callbacks = callbacks;
    this.#sinks = sinks;
  }

  /** Build a wired WebKit view hosted in a native child of `options.hwnd`. */
  static create(options: WebViewOptions): WindowsWebView {
    ensureOleInitialized();
    const s = loadWebKit2().symbols;
    const sinks: TrampolineSinks = {
      messages: new Map(options.messageHandlers.map(({ name, onMessage }) => [name, onMessage])),
      navigation: options.onNavigationEvent,
      ui: { close: options.onClose, createNewPage: options.onCreateNewPage },
    };
    const { controller, callbacks } = createUserContent(
      options.userScripts,
      options.messageHandlers.map(({ name }) => name),
      (name, body) => sinks.messages.get(name)?.(body),
    );
    const pageConfig = options.configuration ?? s.WKPageConfigurationCreate();
    if (pageConfig === null) {
      throw new FFIError('WKPageConfigurationCreate returned NULL');
    }
    shareEngineContext(pageConfig);
    s.WKPageConfigurationSetUserContentController(pageConfig, controller);

    const hostWindow = createNativeChildHost(options.hwnd, options.width, options.height);

    // RECT{left,top,right,bottom}, passed by hidden pointer (see WKViewCreate in webkit2-ffi.ts).
    const rect = new Int32Array([0, 0, options.width, options.height]);
    const view = s.WKViewCreate(rect, pageConfig, hostWindow);
    if (options.configuration === undefined) {
      wkRelease(pageConfig);
    }
    if (view === null) {
      throw new FFIError('WKViewCreate returned NULL');
    }
    s.WKViewSetIsInWindow(view, 1);
    const page = s.WKViewGetPage(view);
    if (page === null) {
      throw new FFIError('WKViewGetPage returned NULL');
    }

    callbacks.push(...setupUIClient(page, sinks.ui));
    if (options.onNavigationEvent !== undefined) {
      callbacks.push(...setupNavigationClient(page, (event) => sinks.navigation?.(event)));
      callbacks.push(
        ...setupTitleClient(page, (title) =>
          sinks.navigation?.({ type: 'page-title-updated', title }),
        ),
      );
    }

    return new WindowsWebView(view, page, hostWindow, controller, callbacks, sinks);
  }

  /** @internal The page this view shows, borrowed. */
  page(): Pointer {
    return this.#page;
  }

  /** @internal WebKit's CSP-proof evaluation calls, `undefined` on an engine without them. */
  nativeEvaluation(): ReturnType<typeof nativeEvaluation> {
    return nativeEvaluation();
  }

  /** Navigate to a URL (http/https/file/about). */
  loadURL(url: string): void {
    const urlRef = wkUrl(url);
    loadWebKit2().symbols.WKPageLoadURL(this.#page, urlRef);
    wkRelease(urlRef);
  }

  /** Load an inline HTML string with an optional base URL for relative refs. */
  loadHTML(html: string, baseUrl?: string): void {
    const wk = loadWebKit2();
    const htmlRef = wkString(html);
    const baseRef = baseUrl !== undefined ? wkUrl(baseUrl) : null;
    wk.symbols.WKPageLoadHTMLString(this.#page, htmlRef, baseRef);
    wkRelease(htmlRef);
    wkRelease(baseRef);
  }

  /** Evaluate JS in the page world, fire-and-forget. */
  evaluateJavaScript(code: string): void {
    const codeRef = wkString(code);
    loadWebKit2().symbols.WKPageEvaluateJavaScriptInMainFrame(this.#page, codeRef, null, null);
    wkRelease(codeRef);
  }

  /** The URL being loaded while a navigation is pending, else the page's. */
  activeURL(): string {
    const urlRef = loadWebKit2().symbols.WKPageCopyActiveURL(this.#page);
    if (urlRef === null) {
      return '';
    }
    const url = wkUrlToJs(urlRef);
    wkRelease(urlRef);
    return url;
  }

  /** The URL of the page shown, `''` before the first commit; the active URL names a pending load. */
  getURL(): string {
    const committed = loadOptionalWebKit2().committedUrl?.WKPageCopyCommittedURL;
    const urlRef =
      committed === undefined
        ? loadWebKit2().symbols.WKPageCopyActiveURL(this.#page)
        : committed(this.#page);
    if (urlRef === null) {
      return '';
    }
    const url = wkUrlToJs(urlRef);
    wkRelease(urlRef);
    return url;
  }

  /** The current page title, or `''` if none. */
  getTitle(): string {
    return copyPageTitle(this.#page);
  }

  reload(): void {
    loadWebKit2().symbols.WKPageReload(this.#page);
  }

  reloadIgnoringCache(): void {
    loadWebKit2().symbols.WKPageReloadFromOrigin(this.#page);
  }

  stop(): void {
    loadWebKit2().symbols.WKPageStopLoading(this.#page);
  }

  goBack(): void {
    loadWebKit2().symbols.WKPageGoBack(this.#page);
  }

  goForward(): void {
    loadWebKit2().symbols.WKPageGoForward(this.#page);
  }

  canGoBack(): boolean {
    return loadWebKit2().symbols.WKPageCanGoBack(this.#page);
  }

  canGoForward(): boolean {
    return loadWebKit2().symbols.WKPageCanGoForward(this.#page);
  }

  /** The WKView's own HWND (it handles input and focus); 0 once disposed. */
  viewWindow(): bigint {
    return this.#disposed ? 0n : loadWebKit2().symbols.WKViewGetWindow(this.#view);
  }

  /** Resize the host child + the WKView to fill `width` x `height` physical px. */
  resize(width: number, height: number): void {
    const user32 = loadUser32().symbols;
    user32.SetWindowPos(
      this.#hostWindow,
      0n,
      0,
      0,
      width,
      height,
      SWP_NOMOVE | SWP_NOZORDER | SWP_NOACTIVATE,
    );
    const viewWindow = loadWebKit2().symbols.WKViewGetWindow(this.#view);
    if (viewWindow !== 0n) {
      user32.MoveWindow(viewWindow, 0, 0, width, height, 1);
    }
  }

  /** Render at the window's monitor scale (WinCairo's own may not follow a monitor change). */
  setDeviceScale(scale: number): void {
    if (!this.#disposed) {
      loadOptionalWebKit2().backingScale?.WKPageSetCustomBackingScaleFactor(this.#page, scale);
    }
  }

  setZoomFactor(factor: number): void {
    loadWebKit2().symbols.WKPageSetPageZoomFactor(this.#page, factor);
  }

  setUserAgent(userAgent: string): void {
    const uaRef = wkString(userAgent);
    loadWebKit2().symbols.WKPageSetCustomUserAgent(this.#page, uaRef);
    wkRelease(uaRef);
  }

  /** Post a synthesized input event to this view's HWND (trusted on WinCairo). */
  sendInputEvent(event: NativeInputEvent): void {
    const hwnd = loadWebKit2().symbols.WKViewGetWindow(this.#view);
    if (hwnd !== 0n) {
      deliverWindowsInputEvent(hwnd, event, this.#heldButtons, windowScale(hwnd));
    }
    this.#heldButtons = heldButtonsAfter(event, this.#heldButtons);
  }

  /**
   * Idempotent. The WKView is never released (D043: that re-enters a JSCallback mid-teardown),
   * so blank the page to stop its scripts, media and sockets until process exit.
   */
  dispose(): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    const wk = loadWebKit2().symbols;
    // Clear WebKit's clients FIRST: any earlier WebKit call (even stop-loading) re-fires a
    // nav callback into a trampoline mid-teardown and crashes bun:ffi.
    wk.WKPageSetPageNavigationClient(this.#page, null);
    clearTitleClient(this.#page);
    clearUIClient(this.#page);
    wk.WKUserContentControllerRemoveAllUserMessageHandlers(this.#retainedController);
    // So the blank page runs no preload.
    wk.WKUserContentControllerRemoveAllUserScripts(this.#retainedController);
    this.loadURL('about:blank');
    wkRelease(this.#retainedController);
    this.#sinks.messages.clear();
    this.#sinks.navigation = undefined;
    this.#sinks.ui.close = undefined;
    this.#sinks.ui.createNewPage = undefined;
    retainedTrampolines.push(...this.#callbacks);
  }
}
