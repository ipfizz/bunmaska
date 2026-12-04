import { FFIType, ptr } from 'bun:ffi';
import type { Handle } from '../macos/objc';
import type {
  NativeInputEvent,
  NativeNavigationEvent,
  NativeWebContents,
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
} from '../native';
import { askWindowOpen } from '../seam-state';
import {
  type PopupRequest,
  registerBrowser,
  sharedClient,
  sharedDevToolsObserver,
  unregisterBrowser,
} from './cef-client';
import { CdpSession } from './cef-devtools';
import { BROWSER, callMethod, HOST, release, SIZE, setPtr, toAddress } from './cef-ffi';
import { historyPosition } from './cef-history';
import { CefPage } from './cef-page';
import { expectPopup, hostPopupIn } from './cef-popup';

const ZOOM_STEP = 1.2;

/** `data:` URL for {@link CefWebContents.loadHTML}; a base URL becomes a `<base>` element. */
export const htmlDataUrl = (html: string, baseUrl?: string): string => {
  const base =
    baseUrl !== undefined && baseUrl.length > 0
      ? `<base href="${baseUrl.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`
      : '';
  return `data:text/html;charset=utf-8;base64,${Buffer.from(base + html).toString('base64')}`;
};

/** Builds a window.open popup's window, whose contents get CEF's browser once it exists. */
export type PopupBuilder = (options: NativeWindowOptions) => {
  readonly window: NativeWindow;
  readonly contents: CefWebContents;
  /** The window's content view, which CEF builds the popup's browser in. */
  readonly view: Handle;
  readonly width: number;
  readonly height: number;
};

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
      onBeforePopup: (request) => this.#allowPopup(request),
      onBeforeBrowse: (url, isMainFrame, transition, isRedirect) =>
        !isMainFrame || isRedirect || this.#page.allowsMainFrameNavigation(url, transition),
      onDevToolsMessage: (text) => this.#session.receive(text),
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

  /** The page's window.open through the app's handler; on allow, CEF builds it in our window. */
  #allowPopup(request: PopupRequest): boolean {
    let built: ReturnType<PopupBuilder> | undefined;
    const view = askWindowOpen(
      this.#onWindowOpen,
      { url: request.url, features: request.features, disposition: request.disposition },
      (options) => {
        built = this.#buildPopup(options);
        return { window: built.window, view: built.view };
      },
    );
    if (view === undefined || built === undefined) {
      return false;
    }
    const popup = built;
    try {
      hostPopupIn(request.windowInfo, popup.view, popup.width, popup.height);
      expectPopup({
        opener: this.#id,
        popupId: request.popupId,
        view: popup.view,
        adopt: (browser) => popup.contents.adopt(browser, false),
        abort: () => {
          popup.contents.abandon();
          popup.window.destroy();
        },
      });
    } catch (error) {
      popup.window.destroy();
      throw error;
    }
    return true;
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
    if (!this.#alive) {
      return;
    }
    const windowInfo = Buffer.alloc(SIZE.windowInfo);
    setPtr(windowInfo, 0, SIZE.windowInfo);
    const settings = Buffer.alloc(SIZE.browserSettings);
    setPtr(settings, 0, SIZE.browserSettings);
    callMethod(
      this.#host,
      HOST.showDevTools,
      [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
      FFIType.void,
      ptr(windowInfo),
      sharedClient(),
      ptr(settings),
      null,
    );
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

  /** Force-close the browser (no unload handlers), now or once adopted; {@link closed} settles after. */
  close(): void {
    this.#closing = true;
    if (this.#alive) {
      callMethod(this.#host, HOST.closeBrowser, [FFIType.i32], FFIType.void, 1);
    }
  }
}
