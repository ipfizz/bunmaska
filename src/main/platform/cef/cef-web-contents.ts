import { FFIType, ptr } from 'bun:ffi';
import type {
  NativeInputEvent,
  NativeNavigationEvent,
  NativeWebContents,
  NativeWindowOpenRequest,
  NativeWindowOptions,
} from '../native';
import { registerBrowser, sharedDevToolsObserver, unregisterBrowser } from './cef-client';
import { CdpSession } from './cef-devtools';
import { BROWSER, callMethod, HOST, release, toAddress } from './cef-ffi';
import { historyPosition } from './cef-history';
import { CefPage } from './cef-page';
import { htmlDataUrl } from './cef-page-scripts';
import type { PermissionAsk } from './cef-permissions';
import { allowPopup, type PopupBuilder } from './cef-popup';
import { showDevTools } from './cef-runtime';

const ZOOM_STEP = 1.2;

/** A Chromium page in a CEF browser, driven over the in-process DevTools protocol. */
export class CefWebContents implements NativeWebContents {
  #browser = 0;
  #host = 0;
  #id = 0;
  #registration = 0;
  readonly #session: CdpSession;
  readonly #page: CefPage;
  readonly #closed: Promise<void>;
  #resolveClosed: () => void = () => undefined;
  readonly #requestClose: () => void;
  readonly #buildPopup: PopupBuilder;
  /** The browser exists: adopted, and not yet destroyed. */
  #alive = false;
  #destroyed = false;
  #closing = false;
  #onWindowOpen: ((request: NativeWindowOpenRequest) => void) | undefined;
  #permissions: PermissionAsk | undefined;

  /**
   * `requestClose` closes the window for the page's `window.close()`. A popup's contents exist
   * before CEF creates its browser, which {@link adopt} hands over.
   */
  constructor(
    options: NativeWindowOptions,
    requestClose: () => void,
    buildPopup: PopupBuilder,
    role: { readonly popup?: boolean } = {},
  ) {
    this.#requestClose = requestClose;
    this.#buildPopup = buildPopup;
    this.#session = new CdpSession((json) => {
      const bytes = Buffer.from(json);
      return (
        this.#alive &&
        Number(
          callMethod(
            this.#host,
            HOST.sendDevToolsMessage,
            [FFIType.ptr, FFIType.u64],
            FFIType.i32,
            ptr(bytes),
            bytes.length,
          ),
        ) === 1
      );
    });
    this.#closed = new Promise((resolve) => {
      this.#resolveClosed = resolve;
    });
    this.#page = new CefPage(this.#session, options, role);
    this.#page.onCloseRequest(() => this.#pageClose());
  }

  /** Resolves once CEF destroyed the browser (after {@link close}), or never made it. */
  get closed(): Promise<void> {
    return this.#closed;
  }

  /**
   * Takes over CEF's reference to `browser`. A window's own browser starts on a bootstrap
   * about:blank and arms the page once that stopped loading; a popup's arms at once.
   */
  adopt(browser: number, bootstrapped: boolean): void {
    this.#browser = browser;
    this.#host = toAddress(callMethod(browser, BROWSER.getHost, [], FFIType.ptr));
    this.#id = Number(callMethod(browser, BROWSER.getIdentifier, [], FFIType.i32));
    this.#alive = true;
    registerBrowser(this.#id, {
      onLoadingStateChange: (isLoading) => {
        if (!isLoading) {
          this.#page.boot();
        }
      },
      onMainFrameLoadEnd: () => undefined,
      onMainFrameLoadError: (code, text, url) => this.#page.loadFailed(code, text, url),
      onTitleChange: (title) => this.#page.titleChanged(title),
      // A popup may load what its opener may: it inherits a sandbox: false.
      onBeforePopup: (request) =>
        this.#page.mayLoad(request.url) &&
        allowPopup(request, this.#id, this.#onWindowOpen, (options) =>
          this.#buildPopup(this.#page.remoteAllowed ? { ...options, sandbox: false } : options),
        ),
      onBeforeBrowse: (url, isMainFrame, transition, isRedirect) =>
        this.#page.allowsNavigation(url, isMainFrame, transition, isRedirect),
      onDevToolsMessage: (text) => this.#session.receive(text),
      onPermissionRequest: (request, decide) =>
        this.#permissions === undefined ? decide(undefined) : this.#permissions(request, decide),
      onDoClose: () => this.#pageClose(),
      onBeforeClose: () => this.#destroy(),
    });
    this.#registration = toAddress(
      callMethod(
        this.#host,
        HOST.addDevToolsMessageObserver,
        [FFIType.ptr],
        FFIType.ptr,
        sharedDevToolsObserver(),
      ),
    );
    if (!bootstrapped) {
      this.#page.boot();
    }
    if (this.#closing) {
      this.close();
    }
  }

  /** CEF gave up on the popup this contents was made for. */
  abandon(): void {
    this.#destroyed = true;
    this.#session.close('the popup was never created');
    this.#resolveClosed();
  }

  #destroy(): void {
    this.#alive = false;
    this.#destroyed = true;
    this.#session.close('the browser closed');
    unregisterBrowser(this.#id);
    release(this.#registration);
    release(this.#host);
    release(this.#browser);
    this.#resolveClosed();
  }

  #pageClose(): void {
    if (!this.#closing) {
      this.#requestClose();
    }
  }

  loadURL(url: string): void {
    this.#page.loadURL(url);
  }

  loadHTML(html: string, baseUrl?: string): void {
    this.loadURL(htmlDataUrl(html, baseUrl));
  }

  getURL(): string {
    return this.#page.getURL();
  }

  getTitle(): string {
    return this.#page.getTitle();
  }

  #browserCall(offset: number): void {
    if (this.#alive) {
      callMethod(this.#browser, offset, [], FFIType.void);
    }
  }

  reload(): void {
    this.#browserCall(BROWSER.reload);
  }

  reloadIgnoringCache(): void {
    this.#browserCall(BROWSER.reloadIgnoreCache);
  }

  stop(): void {
    this.#browserCall(BROWSER.stopLoad);
  }

  goBack(): void {
    this.#browserCall(BROWSER.goBack);
  }

  goForward(): void {
    this.#browserCall(BROWSER.goForward);
  }

  canGoBack(): boolean {
    return this.#alive && historyPosition(this.#host).index > 0;
  }

  canGoForward(): boolean {
    if (!this.#alive) {
      return false;
    }
    const { index, total } = historyPosition(this.#host);
    return index < total - 1;
  }

  async executeJavaScript(code: string): Promise<unknown> {
    if (this.#closing) {
      throw new Error('executeJavaScript failed: web contents destroyed');
    }
    try {
      return await this.#page.evaluate(code);
    } catch (error) {
      // As on WebKit: an exec cut off by the close must not become an unhandled rejection.
      if (this.#closing) {
        return undefined;
      }
      throw error;
    }
  }

  async printToPDF(): Promise<Uint8Array> {
    const response = await this.#page.call('Page.printToPDF');
    return new Uint8Array(Buffer.from(String(response['data']), 'base64'));
  }

  async capturePage(): Promise<Uint8Array> {
    const response = await this.#page.call('Page.captureScreenshot', { format: 'png' });
    return new Uint8Array(Buffer.from(String(response['data']), 'base64'));
  }

  openDevTools(): void {
    if (this.#alive) {
      showDevTools(this.#host);
    }
  }

  closeDevTools(): void {
    if (this.#alive) {
      callMethod(this.#host, HOST.closeDevTools, [], FFIType.void);
    }
  }

  setZoomFactor(factor: number): void {
    if (this.#alive && factor > 0) {
      callMethod(
        this.#host,
        HOST.setZoomLevel,
        [FFIType.f64],
        FFIType.void,
        Math.log(factor) / Math.log(ZOOM_STEP),
      );
    }
  }

  setUserAgent(userAgent: string): void {
    this.#page.setUserAgent(userAgent);
  }

  sendInputEvent(event: NativeInputEvent): void {
    this.#page.sendInputEvent(event);
  }

  sendEnvelopeToRenderer(envelopeJson: string): void {
    if (!this.#destroyed) {
      this.#page.sendEnvelopeToRenderer(envelopeJson);
    }
  }

  onRendererEnvelope(callback: (envelopeJson: string) => void): void {
    this.#page.onRendererEnvelope(callback);
  }

  onNavigation(callback: (event: NativeNavigationEvent) => void): void {
    this.#page.onNavigation(callback);
  }

  onWillNavigate(callback: (url: string) => boolean): void {
    this.#page.onWillNavigate(callback);
  }

  onWindowOpen(callback: (request: NativeWindowOpenRequest) => void): void {
    this.#onWindowOpen = callback;
  }

  onPermissionRequest(callback: PermissionAsk): void {
    this.#permissions = callback;
  }

  /** Force-close the browser (no unload handlers), now or once adopted; {@link closed} settles after. */
  close(): void {
    this.#closing = true;
    if (this.#alive) {
      callMethod(this.#host, HOST.closeBrowser, [FFIType.i32], FFIType.void, 1);
    }
  }
}
