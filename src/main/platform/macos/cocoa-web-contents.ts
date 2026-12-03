import { UnsupportedPlatformError } from '../../../common/errors';
import { createLogger } from '../../../common/logger';
import { runExec } from '../../ipc/exec-wrapper';
import type {
  NativeNavigationEvent,
  NativePermissionRequest,
  NativeWebContents,
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
} from '../native';
import { AppNavigations, askWindowOpen, Listeners, RendererBridge } from '../seam-state';
import { dispatchScript } from '../web-scripts';
import { callAsyncJavaScript, evaluateProgram } from './cocoa-evaluate';
import { nsString, nsStringToString } from './cocoa-foundation';
import {
  msgSendF64,
  msgSendPtr,
  msgSendPtr4,
  msgSendPtrPtr,
  msgSendReturnsU8,
} from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { capturePage, printToPDF } from './cocoa-web-render';
import { committedUrlSelector } from './cocoa-webkit';
import type { Handle } from './objc';

const log = createLogger('macos-backend');

/** Builds a window.open popup's window around a web view made from WebKit's `configuration`. */
export type PopupBuilder = (
  options: NativeWindowOptions,
  configuration: Handle,
) => { readonly window: NativeWindow; readonly view: Handle };

export class MacOSWebContents implements NativeWebContents {
  #webview: Handle;
  readonly #isolatedWorld: Handle;
  readonly #buildPopup: PopupBuilder;
  // Internal dispatch targets the ISOLATED world, where `__bunmaska` lives.
  readonly #bridge = new RendererBridge((json) =>
    this.#evaluateInWorld(dispatchScript(json), this.#isolatedWorld),
  );
  readonly #envelopeListeners = new Listeners<string>();
  readonly #navigationListeners = new Listeners<NativeNavigationEvent>();
  readonly #appNavigations = new AppNavigations();
  #willNavigate: ((url: string) => boolean) | undefined;
  #windowOpenCallback: ((request: NativeWindowOpenRequest) => void) | undefined;
  #permissionCallback:
    | ((request: NativePermissionRequest, decide: (granted: boolean | undefined) => void) => void)
    | undefined;
  #destroyed = false;

  constructor(webview: Handle, isolatedWorld: Handle, buildPopup: PopupBuilder) {
    this.#webview = webview;
    this.#isolatedWorld = isolatedWorld;
    this.#buildPopup = buildPopup;
  }

  /** @internal Called by the script message handler with renderer envelopes. */
  deliverRendererEnvelope(envelopeJson: string): void {
    this.#bridge.markReady();
    this.#envelopeListeners.emit(envelopeJson);
  }

  /** @internal Close-path teardown; WebKit fails every evaluation still in flight. */
  markClosed(): void {
    this.#destroyed = true;
    // Messaging nil is a no-op, so every later call is safe once the view is released.
    this.#webview = 0n;
  }

  /** @internal Called by the navigation delegate for each navigation event. */
  deliverNavigation(event: NativeNavigationEvent): void {
    this.#bridge.observe(event);
    this.#navigationListeners.emit(event);
  }

  /** @internal The navigation delegate's question about a main-frame navigation the page started. */
  allowsNavigation(url: string): boolean {
    return this.#appNavigations.claim(url) || (this.#willNavigate?.(url) ?? true);
  }

  /** @internal The UI delegate's window.open: the popup's web view, or nil to refuse it. */
  deliverWindowOpen(
    request: Omit<NativeWindowOpenRequest, 'createWindow'>,
    configuration: Handle,
  ): Handle {
    const popup = askWindowOpen(this.#windowOpenCallback, request, (options) =>
      this.#buildPopup(options, configuration),
    );
    return popup ?? 0n;
  }

  /** @internal Called by the UI delegate; WebKit decides when nothing listens. */
  deliverPermissionRequest(
    request: NativePermissionRequest,
    decide: (granted: boolean | undefined) => void,
  ): void {
    if (this.#permissionCallback === undefined) {
      decide(undefined);
    } else {
      this.#permissionCallback(request, decide);
    }
  }

  loadURL(url: string): void {
    this.#appNavigations.expect(url);
    const rt = cocoa();
    const nsUrl = msgSendPtr(
      rt.classes.get('NSURL'),
      rt.selectors.get('URLWithString:'),
      nsString(url),
    );
    const request = msgSendPtr(
      rt.classes.get('NSURLRequest'),
      rt.selectors.get('requestWithURL:'),
      nsUrl,
    );
    msgSendPtr(this.#webview, rt.selectors.get('loadRequest:'), request);
  }

  loadHTML(html: string, baseUrl?: string): void {
    this.#appNavigations.expect(baseUrl ?? 'about:blank');
    const rt = cocoa();
    const base =
      baseUrl === undefined
        ? 0n
        : msgSendPtr(
            rt.classes.get('NSURL'),
            rt.selectors.get('URLWithString:'),
            nsString(baseUrl),
          );
    msgSendPtrPtr(this.#webview, rt.selectors.get('loadHTMLString:baseURL:'), nsString(html), base);
  }

  getURL(): string {
    const rt = cocoa();
    const url = rt.msgSend(this.#webview, rt.selectors.get(committedUrlSelector()));
    if (url === 0n) {
      return '';
    }
    return nsStringToString(rt.msgSend(url, rt.selectors.get('absoluteString')));
  }

  getTitle(): string {
    return nsStringToString(cocoa().msgSend(this.#webview, cocoa().selectors.get('title')));
  }

  reload(): void {
    cocoa().msgSend(this.#webview, cocoa().selectors.get('reload'));
  }

  reloadIgnoringCache(): void {
    cocoa().msgSend(this.#webview, cocoa().selectors.get('reloadFromOrigin'));
  }

  stop(): void {
    cocoa().msgSend(this.#webview, cocoa().selectors.get('stopLoading'));
  }

  goBack(): void {
    cocoa().msgSend(this.#webview, cocoa().selectors.get('goBack'));
  }

  goForward(): void {
    cocoa().msgSend(this.#webview, cocoa().selectors.get('goForward'));
  }

  canGoBack(): boolean {
    return msgSendReturnsU8(this.#webview, cocoa().selectors.get('canGoBack')) === 1;
  }

  canGoForward(): boolean {
    return msgSendReturnsU8(this.#webview, cocoa().selectors.get('canGoForward')) === 1;
  }

  /** In the page world (Electron's main world), through D022b completion blocks. */
  executeJavaScript(code: string): Promise<unknown> {
    if (this.#destroyed) {
      return Promise.reject(new Error('executeJavaScript failed: web contents destroyed'));
    }
    const webview = this.#webview;
    return runExec(
      code,
      (body) => callAsyncJavaScript(webview, body),
      (program) => evaluateProgram(webview, program),
    );
  }

  printToPDF(): Promise<Uint8Array> {
    if (this.#destroyed) {
      return Promise.reject(new Error('printToPDF failed: web contents destroyed'));
    }
    return printToPDF(this.#webview);
  }

  capturePage(): Promise<Uint8Array> {
    if (this.#destroyed) {
      return Promise.reject(new Error('capturePage failed: web contents destroyed'));
    }
    return capturePage(this.#webview);
  }

  sendInputEvent(): void {
    throw new UnsupportedPlatformError('webContents.sendInputEvent is not yet supported on macOS');
  }

  /** Show the inspector through the private `-[WKWebView _inspector]` SPI; never throws. */
  openDevTools(): void {
    try {
      const rt = cocoa();
      const inspector = rt.msgSend(this.#webview, rt.selectors.get('_inspector'));
      if (inspector === 0n) {
        return;
      }
      rt.msgSend(inspector, rt.selectors.get('show'));
    } catch (error) {
      log.warn('openDevTools failed (private inspector SPI unavailable)', error);
    }
  }

  closeDevTools(): void {
    try {
      const rt = cocoa();
      const inspector = rt.msgSend(this.#webview, rt.selectors.get('_inspector'));
      if (inspector === 0n) {
        return;
      }
      rt.msgSend(inspector, rt.selectors.get('close'));
    } catch (error) {
      log.warn('closeDevTools failed (private inspector SPI unavailable)', error);
    }
  }

  setZoomFactor(factor: number): void {
    msgSendF64(this.#webview, cocoa().selectors.get('setPageZoom:'), factor);
  }

  setUserAgent(userAgent: string): void {
    // Takes effect on the next navigation.
    msgSendPtr(this.#webview, cocoa().selectors.get('setCustomUserAgent:'), nsString(userAgent));
  }

  sendEnvelopeToRenderer(envelopeJson: string): void {
    if (!this.#destroyed) {
      this.#bridge.send(envelopeJson);
    }
  }

  /** Fire-and-forget in `world`'s main frame: nil frame, nil completion handler (D021). */
  #evaluateInWorld(code: string, world: Handle): void {
    const rt = cocoa();
    msgSendPtr4(
      this.#webview,
      rt.selectors.get('evaluateJavaScript:inFrame:inContentWorld:completionHandler:'),
      nsString(code),
      0n,
      world,
      0n,
    );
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

  onPermissionRequest(
    callback: (
      request: NativePermissionRequest,
      decide: (granted: boolean | undefined) => void,
    ) => void,
  ): void {
    this.#permissionCallback = callback;
  }
}
