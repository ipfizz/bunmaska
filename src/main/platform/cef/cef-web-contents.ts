import { FFIType, ptr } from 'bun:ffi';
import type {
  NativeInputEvent,
  NativeNavigationEvent,
  NativeWebContents,
  NativeWindowOpenRequest,
  NativeWindowOptions,
} from '../native';
import {
  registerBrowser,
  sharedClient,
  sharedDevToolsObserver,
  unregisterBrowser,
} from './cef-client';
import { CdpSession } from './cef-devtools';
import { BROWSER, callMethod, HOST, release, SIZE, setPtr, toAddress } from './cef-ffi';
import { historyPosition } from './cef-history';
import { CefPage } from './cef-page';

const ZOOM_STEP = 1.2;

/** `data:` URL for {@link CefWebContents.loadHTML}; a base URL becomes a `<base>` element. */
export const htmlDataUrl = (html: string, baseUrl?: string): string => {
  const base =
    baseUrl !== undefined && baseUrl.length > 0
      ? `<base href="${baseUrl.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}">`
      : '';
  return `data:text/html;charset=utf-8;base64,${Buffer.from(base + html).toString('base64')}`;
};

/** A Chromium page in a CEF browser, driven over the in-process DevTools protocol. */
export class CefWebContents implements NativeWebContents {
  readonly #browser: number;
  readonly #host: number;
  readonly #page: CefPage;
  readonly #closed: Promise<void>;
  readonly #registration: number;
  #alive = true;
  #closing = false;
  #onWindowOpen: ((request: NativeWindowOpenRequest) => void) | undefined;

  /** `requestClose` closes the window for the page's `window.close()`. */
  constructor(browser: number, options: NativeWindowOptions, requestClose: () => void) {
    this.#browser = browser;
    this.#host = toAddress(callMethod(browser, BROWSER.getHost, [], FFIType.ptr));
    const session = new CdpSession((json) => {
      const bytes = Buffer.from(json);
      return (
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
    let resolveClosed: () => void = () => undefined;
    this.#closed = new Promise((resolve) => {
      resolveClosed = resolve;
    });
    const id = Number(callMethod(browser, BROWSER.getIdentifier, [], FFIType.i32));
    registerBrowser(id, {
      onLoadingStateChange: (isLoading) => {
        if (!isLoading) {
          this.#page.boot();
        }
      },
      onMainFrameLoadEnd: () => undefined,
      onMainFrameLoadError: (code, text, url) => this.#page.loadFailed(code, text, url),
      onTitleChange: (title) => this.#page.titleChanged(title),
      // ponytail: every popup refused; hosting one means filling on_before_popup's windowInfo.
      onBeforePopup: (url) => this.#onWindowOpen?.({ url }),
      onBeforeBrowse: (url, isMainFrame, transition, isRedirect) =>
        !isMainFrame || isRedirect || this.#page.allowsMainFrameNavigation(url, transition),
      onDevToolsMessage: (text) => session.receive(text),
      onDoClose: () => {
        if (!this.#closing) {
          requestClose();
        }
      },
      onBeforeClose: () => {
        this.#alive = false;
        session.close('the browser closed');
        unregisterBrowser(id);
        release(this.#registration);
        release(this.#host);
        release(this.#browser);
        resolveClosed();
      },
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
    this.#page = new CefPage(session, options);
    this.#page.onCloseRequest(() => {
      if (!this.#closing) {
        requestClose();
      }
    });
  }

  /** Resolves once CEF destroyed the browser (after {@link close}). */
  get closed(): Promise<void> {
    return this.#closed;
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
    if (this.#alive) {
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

  /** Force-close the browser (no unload handlers); {@link closed} settles after. */
  close(): void {
    this.#closing = true;
    if (this.#alive) {
      callMethod(this.#host, HOST.closeBrowser, [FFIType.i32], FFIType.void, 1);
    }
  }
}
