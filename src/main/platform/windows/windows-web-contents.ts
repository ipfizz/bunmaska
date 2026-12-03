import type { Pointer } from 'bun:ffi';
import { UnsupportedPlatformError } from '../../../common/errors';
import { createLogger } from '../../../common/logger';
import { DOM_READY_HANDLER_NAME } from '../dom-ready';
import { runExec } from '../../ipc/exec-wrapper';
import { ExecResultChannel } from '../exec-result-channel';
import type {
  NativeInputEvent,
  NativeNavigationEvent,
  NativeProtocol,
  NativeWebContents,
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
} from '../native';
import { AppNavigations, askWindowOpen, Listeners, RendererBridge } from '../seam-state';
import {
  dispatchScript,
  EXEC_HANDLER_NAME,
  IPC_HANDLER_NAME,
  injectedScripts,
} from '../web-scripts';
import { WINDOW_HANDLER_NAME } from '../window-controls';
import { callAsyncInPage, evaluateInPage } from './windows-evaluate';
import { WindowsWebView } from './windows-webkit-view';

const log = createLogger('windows-web-contents');

/** Builds a popup's window around a view from WebKit's `configuration` (windows-backend.ts). */
export type PopupWindowFactory = (
  options: NativeWindowOptions,
  configuration: Pointer,
) => { readonly window: NativeWindow; readonly contents: WindowsWebContents };

/** Windows {@link NativeWebContents}: a WinCairo `WKView` wired for IPC + JS eval. */
export class WindowsWebContents implements NativeWebContents {
  readonly #webView: WindowsWebView;
  readonly #exec: ExecResultChannel;
  readonly #bridge = new RendererBridge((json) =>
    this.#webView.evaluateJavaScript(dispatchScript(json)),
  );
  readonly #envelopeListeners = new Listeners<string>();
  readonly #navigationListeners = new Listeners<NativeNavigationEvent>();
  readonly #windowOpListeners = new Listeners<string>();
  readonly #appNavigations = new AppNavigations();
  readonly #closeRequests = new Listeners<void>();
  #willNavigate: ((url: string) => boolean) | undefined;
  #windowOpenCallback: ((request: NativeWindowOpenRequest) => void) | undefined;
  #popupWindow: PopupWindowFactory | undefined;
  #destroyed = false;

  /** `popupConfiguration` is the one createNewPage passed for a window.open popup. */
  constructor(
    hwnd: bigint,
    width: number,
    height: number,
    preloadScript?: string,
    frame?: boolean,
    protocol?: NativeProtocol,
    popupConfiguration?: Pointer,
  ) {
    const schemes = protocol?.schemes ?? [];
    if (schemes.length > 0) {
      // ponytail: the WinCairo C API has no URL-scheme handler hook at wpewebkit-2.52.5.
      log.warn(`protocol.handle schemes are not served on Windows yet: ${schemes.join(', ')}`);
    }
    // ponytail: no context isolation (S03), preload + window.__bunmaska share the page world;
    // isolation needs a WKBundle script world, i.e. compiled code (D011).
    const scripts = injectedScripts({
      preloadScript,
      frame,
      domReadyWorld: 'page',
      nativeOpChannel: true,
      resizeEdges: true,
    });
    this.#webView = WindowsWebView.create({
      hwnd,
      width,
      height,
      userScripts: [...scripts.isolated, ...scripts.page],
      messageHandlers: [
        {
          name: IPC_HANDLER_NAME,
          onMessage: (json) => {
            this.#bridge.markReady();
            this.#envelopeListeners.emit(json);
          },
        },
        {
          name: EXEC_HANDLER_NAME,
          onMessage: (json) => this.#exec.deliverExecResult(json),
        },
        {
          name: DOM_READY_HANDLER_NAME,
          onMessage: () => this.#dispatchNavigation({ type: 'dom-ready' }),
        },
        {
          name: WINDOW_HANDLER_NAME,
          onMessage: (json) => this.#windowOpListeners.emit(json),
        },
      ],
      onNavigationEvent: (event) => this.#dispatchNavigation(event),
      onClose: () => this.#closeRequests.emit(),
      onCreateNewPage: (configuration, url) =>
        askWindowOpen(this.#windowOpenCallback, { url }, (options) => {
          const popup = this.#popupWindow?.(options, configuration);
          if (popup === undefined) {
            throw new Error('this window cannot build popups');
          }
          return { window: popup.window, view: popup.contents.#webView.page() };
        }) ?? null,
      ...(popupConfiguration === undefined ? {} : { configuration: popupConfiguration }),
    });
    this.#exec = new ExecResultChannel((wrapped) => this.#webView.evaluateJavaScript(wrapped));
  }

  #dispatchNavigation(event: NativeNavigationEvent): void {
    if (event.type === 'did-start-loading') {
      const url = this.#webView.activeURL();
      const started = this.#appNavigations.started;
      // As on Linux: asked as the load starts (unverified on Windows); stopped, it never commits.
      if (!this.#appNavigations.claim(url) && this.#willNavigate?.(url) === false) {
        if (this.#appNavigations.started === started) {
          this.#webView.stop();
        }
        return;
      }
      this.#emitNavigation({ type: 'did-start-navigation', url });
    }
    this.#emitNavigation(event);
  }

  #emitNavigation(event: NativeNavigationEvent): void {
    this.#bridge.observe(event);
    if (event.type === 'did-navigate') {
      this.#exec.documentReplaced();
    }
    this.#navigationListeners.emit(event);
  }

  /** @internal The page called `window.close()`. */
  onCloseRequest(callback: () => void): void {
    this.#closeRequests.add(callback);
  }

  /** @internal How this view's popups get their window; set by the window that hosts it. */
  setPopupWindowFactory(factory: PopupWindowFactory): void {
    this.#popupWindow = factory;
  }

  /** The page's window-op messages (window-controls.ts): drag, resize, minimize, ... as JSON. */
  onWindowOp(callback: (json: string) => void): void {
    this.#windowOpListeners.add(callback);
  }

  loadURL(url: string): void {
    this.#appNavigations.expect(url);
    this.#webView.loadURL(url);
  }

  loadHTML(html: string, baseUrl?: string): void {
    this.#appNavigations.expect(baseUrl ?? 'about:blank');
    this.#webView.loadHTML(html, baseUrl);
  }

  getURL(): string {
    return this.#webView.getURL();
  }

  getTitle(): string {
    return this.#webView.getTitle();
  }

  reload(): void {
    this.#appNavigations.expect(this.#webView.activeURL());
    this.#webView.reload();
  }

  reloadIgnoringCache(): void {
    this.#appNavigations.expect(this.#webView.activeURL());
    this.#webView.reloadIgnoringCache();
  }

  stop(): void {
    this.#webView.stop();
  }

  goBack(): void {
    this.#appNavigations.noteHistoryStep();
    this.#webView.goBack();
  }

  goForward(): void {
    this.#appNavigations.noteHistoryStep();
    this.#webView.goForward();
  }

  canGoBack(): boolean {
    return this.#webView.canGoBack();
  }

  canGoForward(): boolean {
    return this.#webView.canGoForward();
  }

  /**
   * Through WebKit's own calls, which a page's CSP never governs; an engine without them (and a
   * destroyed view) uses the page-world channel, where a strict CSP runs one expression only.
   */
  executeJavaScript(code: string): Promise<unknown> {
    const api = this.#destroyed ? undefined : this.#webView.nativeEvaluation();
    if (api === undefined) {
      return runExec(code, (body) => this.#exec.callAsync(body));
    }
    const page = this.#webView.page();
    return runExec(
      code,
      (body) => callAsyncInPage(api, page, body),
      (program) => evaluateInPage(api, page, program),
    );
  }

  // Engine-blocked on WinCairo: the UI-process WK2 C API on this build exports no
  // PDF sink (`WKPageDrawPagesToPDF` is Cocoa-only; only Begin/Compute/EndPrinting
  // are present, which paginate but yield no PDF data).
  printToPDF(): Promise<Uint8Array> {
    return Promise.reject(
      new UnsupportedPlatformError(
        'webContents.printToPDF is unavailable on Windows: the WinCairo WebKit C API exposes no PDF export',
      ),
    );
  }

  // Engine-blocked on WinCairo: the only snapshot entry points are `WKBundlePage*`
  // (they run in the web content process, unreachable from the UI process over FFI);
  // there is no UI-process `WKPageCreateSnapshot`/`WKViewCreateSnapshot` to call.
  capturePage(): Promise<Uint8Array> {
    return Promise.reject(
      new UnsupportedPlatformError(
        'webContents.capturePage is unavailable on Windows: the WinCairo WebKit C API exposes no UI-process snapshot',
      ),
    );
  }

  openDevTools(): void {
    // ponytail: wire WKInspectorShow(WKPageGetInspector(page)) with developer extras enabled.
    log.warn('openDevTools is not supported on Windows yet: no inspector opens');
  }

  closeDevTools(): void {
    // No inspector ever opens (see openDevTools).
  }

  setZoomFactor(factor: number): void {
    this.#webView.setZoomFactor(factor);
  }

  setUserAgent(userAgent: string): void {
    this.#webView.setUserAgent(userAgent);
  }

  sendInputEvent(event: NativeInputEvent): void {
    this.#webView.sendInputEvent(event);
  }

  /** @internal The WKView's own HWND, which takes the keyboard focus; 0 once disposed. */
  viewWindow(): bigint {
    return this.#webView.viewWindow();
  }

  /** @internal The page's device pixel ratio: the scale of the window's monitor. */
  setDeviceScale(scale: number): void {
    this.#webView.setDeviceScale(scale);
  }

  /** @internal Resize the hosted view to fill the window's new client area. */
  resize(width: number, height: number): void {
    this.#webView.resize(width, height);
  }

  sendEnvelopeToRenderer(envelopeJson: string): void {
    this.#bridge.send(envelopeJson);
  }

  onRendererEnvelope(callback: (envelopeJson: string) => void): void {
    this.#envelopeListeners.add(callback);
  }

  onNavigation(callback: (event: NativeNavigationEvent) => void): void {
    this.#navigationListeners.add(callback);
  }

  onWillNavigate(callback: (url: string) => boolean): void {
    this.#willNavigate = callback;
  }

  onWindowOpen(callback: (request: NativeWindowOpenRequest) => void): void {
    this.#windowOpenCallback = callback;
  }

  /** @internal Reject pending execs and blank the view. Called on window close. */
  dispose(): void {
    this.#destroyed = true;
    this.#exec.destroy();
    this.#webView.dispose();
  }
}
