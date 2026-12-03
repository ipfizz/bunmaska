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
} from '../native';
import { AppNavigations, Listeners, RendererBridge } from '../seam-state';
import {
  dispatchScript,
  EXEC_HANDLER_NAME,
  IPC_HANDLER_NAME,
  injectedScripts,
} from '../web-scripts';
import { WINDOW_HANDLER_NAME } from '../window-controls';
import { WindowsWebView } from './windows-webkit-view';

const log = createLogger('windows-web-contents');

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
  #willNavigate: ((url: string) => boolean) | undefined;

  constructor(
    hwnd: bigint,
    width: number,
    height: number,
    preloadScript?: string,
    frame?: boolean,
    protocol?: NativeProtocol,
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
          onMessage: (json) => this.#dispatchWindowOp(json),
        },
      ],
      onNavigationEvent: (event) => this.#dispatchNavigation(event),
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

  /** Register a handler for window ops a custom title bar triggers (drag, minimize, ...). */
  onWindowOp(callback: (op: string) => void): void {
    this.#windowOpListeners.add(callback);
  }

  #dispatchWindowOp(json: string): void {
    let op: unknown;
    try {
      op = (JSON.parse(json) as { op?: unknown }).op;
    } catch {
      return;
    }
    if (typeof op === 'string') {
      this.#windowOpListeners.emit(op);
    }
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

  /** No native program run here: under a CSP without 'unsafe-eval' only one expression runs. */
  executeJavaScript(code: string): Promise<unknown> {
    return runExec(code, (body) => this.#exec.callAsync(body));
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

  setWindowOpenHandler(_callback: (url: string) => void): void {
    // ponytail: URL dropped (popup still blocked); forward it via WKPageUIClient createNewPage.
    log.warn('setWindowOpenHandler is not supported on Windows yet: the handler is never called');
  }

  /** @internal Reject pending execs and blank the view. Called on window close. */
  dispose(): void {
    this.#exec.destroy();
    this.#webView.dispose();
  }
}
