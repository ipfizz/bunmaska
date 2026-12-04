import type { Pointer } from 'bun:ffi';
import { UnsupportedPlatformError } from '../../../common/errors';
import { runExec } from '../../ipc/exec-wrapper';
import { cstr } from '../cstr';
import type {
  NativeNavigationEvent,
  NativeWebContents,
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
} from '../native';
import { AppNavigations, askWindowOpen, Listeners, RendererBridge } from '../seam-state';
import { CommittedUri } from './committed-uri';
import { readBorrowedString } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { GTK_TRUE } from './gtk-ffi';
import type { SignalRegistry } from './gtk-signals';
import { linuxPrintToPDF } from './linux-print-to-pdf';
import { createLinuxWebView, type WebViewOptions } from './linux-web-view';
import { callAsyncInPageWorld, evaluateInPageWorld, sendToRenderer } from './webkit-ipc';
import { capturePage as webkitCapturePage } from './webkit-snapshot';
import { loadWebKitGtkFFI } from './webkitgtk-ffi';

/** Builds a window.open popup's window around a view related to its opener's. */
export type PopupBuilder = (
  options: NativeWindowOptions,
  relatedView: Pointer,
) => { readonly window: NativeWindow; readonly view: Pointer };

export class LinuxWebContents implements NativeWebContents {
  readonly #view: Pointer;
  readonly #ucm: Pointer;
  readonly #registry: SignalRegistry;
  #destroyed = false;
  readonly #bridge = new RendererBridge((json) => sendToRenderer(this.#view, json));
  readonly #committedUri = new CommittedUri(() => this.#activeUri());
  readonly #navigationListeners = new Listeners<NativeNavigationEvent>();
  readonly #envelopeListeners = new Listeners<string>();
  readonly #closeRequests = new Listeners<void>();
  readonly #appNavigations = new AppNavigations();
  #willNavigate: ((url: string) => boolean) | undefined;
  #windowOpenCallback: ((request: NativeWindowOpenRequest) => void) | undefined;

  /** `relatedView` is the opener of a window.open popup. */
  constructor(options: WebViewOptions, buildPopup: PopupBuilder, relatedView?: Pointer) {
    const wired = createLinuxWebView(
      options,
      {
        onMessage: (json) => {
          this.#bridge.markReady();
          this.#envelopeListeners.emit(json);
        },
        onDomReady: () => this.#dispatchNavigation({ type: 'dom-ready' }),
        onNavigation: (event) => this.#dispatchNavigation(event),
        onWindowOpen: (url) =>
          askWindowOpen(this.#windowOpenCallback, { url }, (popup) =>
            buildPopup(popup, this.#view),
          ) ?? null,
        onCloseRequest: () => this.#closeRequests.emit(),
        onTitleChanged: () =>
          this.#dispatchNavigation({ type: 'page-title-updated', title: this.getTitle() }),
      },
      relatedView,
    );
    this.#view = wired.view;
    this.#ucm = wired.ucm;
    this.#registry = wired.registry;
  }

  #dispatchNavigation(event: NativeNavigationEvent): void {
    // First, so getURL is the committed page while will-navigate is asked.
    this.#committedUri.observe(event);
    if (event.type === 'did-start-loading') {
      const url = this.#activeUri();
      const started = this.#appNavigations.started;
      // WebKitGTK names no frame before a load starts; stopped now, the page never commits.
      if (!this.#appNavigations.claim(url) && this.#willNavigate?.(url) === false) {
        // A listener that loaded another page has replaced this one already.
        if (this.#appNavigations.started === started) {
          this.#live()?.webkit_web_view_stop_loading(this.#view);
        }
        return;
      }
      this.#emitNavigation({ type: 'did-start-navigation', url });
    } else if (event.type === 'did-fail-load' && event.errorCode !== -3 && event.url !== '') {
      // WebKitGTK's default handler then loads its error page for the failed URI.
      this.#appNavigations.expect(event.url);
    }
    this.#emitNavigation(event);
  }

  #emitNavigation(event: NativeNavigationEvent): void {
    this.#bridge.observe(event);
    this.#navigationListeners.emit(event);
  }

  /** @internal The page called `window.close()`. */
  onCloseRequest(callback: () => void): void {
    this.#closeRequests.add(callback);
  }

  /** The underlying `WebKitWebView*` to embed as the window's child. */
  view(): Pointer {
    return this.#view;
  }

  /** WebKitGTK's active URI: a pending navigation's from its start (getURL is the committed one). */
  #activeUri(): string {
    const webkit = this.#live();
    return webkit === undefined
      ? ''
      : readBorrowedString(webkit.webkit_web_view_get_uri(this.#view));
  }

  /** WebKit symbols while the view lives; `undefined` once the window closed and freed it. */
  #live(): ReturnType<typeof loadWebKitGtkFFI>['symbols'] | undefined {
    return this.#destroyed ? undefined : loadWebKitGtkFFI().symbols;
  }

  /** @internal Tear down on window close; every later call is a no-op on the freed view. */
  teardown(): void {
    this.#destroyed = true;
    this.#registry.disconnectAll();
    // Unref on a later tick: close() may run inside this manager's own script-message emission.
    const ucm = this.#ucm;
    setTimeout(() => loadGObjectFFI().symbols.g_object_unref(ucm), 0);
  }

  loadURL(url: string): void {
    this.#appNavigations.expect(url);
    this.#live()?.webkit_web_view_load_uri(this.#view, cstr(url));
  }

  loadHTML(html: string, baseUrl?: string): void {
    this.#appNavigations.expect(baseUrl ?? 'about:blank');
    // base_uri is nullable and FFI cstring cannot encode NULL.
    const baseUri = baseUrl === undefined ? null : cstr(baseUrl);
    this.#live()?.webkit_web_view_load_html(this.#view, cstr(html), baseUri);
  }

  getURL(): string {
    return this.#committedUri.read();
  }

  getTitle(): string {
    const webkit = this.#live();
    return webkit === undefined
      ? ''
      : readBorrowedString(webkit.webkit_web_view_get_title(this.#view));
  }

  reload(): void {
    this.#appNavigations.expect(this.#activeUri());
    this.#live()?.webkit_web_view_reload(this.#view);
  }

  reloadIgnoringCache(): void {
    this.#appNavigations.expect(this.#activeUri());
    this.#live()?.webkit_web_view_reload_bypass_cache(this.#view);
  }

  stop(): void {
    this.#live()?.webkit_web_view_stop_loading(this.#view);
  }

  goBack(): void {
    this.#appNavigations.noteHistoryStep();
    this.#live()?.webkit_web_view_go_back(this.#view);
  }

  goForward(): void {
    this.#appNavigations.noteHistoryStep();
    this.#live()?.webkit_web_view_go_forward(this.#view);
  }

  canGoBack(): boolean {
    return (this.#live()?.webkit_web_view_can_go_back(this.#view) ?? 0) !== 0;
  }

  canGoForward(): boolean {
    return (this.#live()?.webkit_web_view_can_go_forward(this.#view) ?? 0) !== 0;
  }

  setZoomFactor(factor: number): void {
    this.#live()?.webkit_web_view_set_zoom_level(this.#view, factor);
  }

  setUserAgent(userAgent: string): void {
    const webkit = this.#live();
    // Takes effect on the next navigation.
    webkit?.webkit_settings_set_user_agent(
      webkit.webkit_web_view_get_settings(this.#view),
      cstr(userAgent),
    );
  }

  /** In the page world through WebKit's own async calls, which a page's CSP never governs. */
  executeJavaScript(code: string): Promise<unknown> {
    if (this.#destroyed) {
      return Promise.reject(new Error('executeJavaScript failed: web contents destroyed'));
    }
    return runExec(
      code,
      (body) => callAsyncInPageWorld(this.#view, body),
      (program) => evaluateInPageWorld(this.#view, program),
    );
  }

  printToPDF(): Promise<Uint8Array> {
    if (this.#destroyed) {
      return Promise.reject(new Error('printToPDF failed: web contents destroyed'));
    }
    return linuxPrintToPDF(this.#view);
  }

  capturePage(): Promise<Uint8Array> {
    if (this.#destroyed) {
      return Promise.reject(new Error('capturePage failed: web contents destroyed'));
    }
    return webkitCapturePage(this.#view);
  }

  sendInputEvent(): void {
    throw new UnsupportedPlatformError('webContents.sendInputEvent is not yet supported on Linux');
  }

  openDevTools(): void {
    const webkit = this.#live();
    if (webkit === undefined) {
      return;
    }
    // The inspector cannot connect without developer extras.
    webkit.webkit_settings_set_enable_developer_extras(
      webkit.webkit_web_view_get_settings(this.#view),
      GTK_TRUE,
    );
    const inspector = webkit.webkit_web_view_get_inspector(this.#view);
    if (inspector !== null) {
      webkit.webkit_web_inspector_show(inspector);
    }
  }

  closeDevTools(): void {
    const webkit = this.#live();
    const inspector = webkit?.webkit_web_view_get_inspector(this.#view) ?? null;
    if (inspector !== null) {
      webkit?.webkit_web_inspector_close(inspector);
    }
  }

  sendEnvelopeToRenderer(envelopeJson: string): void {
    // An invoke reply or send() can arrive after close, when the view is freed.
    if (!this.#destroyed) {
      this.#bridge.send(envelopeJson);
    }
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
}
