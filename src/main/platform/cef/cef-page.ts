import { createLogger } from '../../../common/logger';
import type { NativeInputEvent, NativeNavigationEvent, NativeWindowOptions } from '../native';
import { AppNavigations, Listeners, RendererBridge } from '../seam-state';
import { dispatchScript, PRELOAD_WORLD_NAME } from '../web-scripts';
import { type CdpParams, type CdpSession, jsonResult, type RemoteObject } from './cef-devtools';
import { TRANSITION } from './cef-ffi';
import { toCdpInput } from './cef-input';
import { BridgeContexts } from './cef-bridge';
import { ERR_BLOCKED_BY_CLIENT, mayLoad, REMOTE_REFUSED } from './cef-content-policy';
import { BINDING, CLOSE_BINDING, documentScripts, WINDOW_BINDING } from './cef-page-scripts';
import { isDragOp } from '../window-controls';

const log = createLogger('cef-web-contents');

/**
 * A popup starts on its own page; a frameless window's page hands its drag-region presses to
 * `startDrag`.
 */
export type PageRole = { readonly popup?: boolean; readonly startDrag?: () => void };

/**
 * A CEF browser's page as its DevTools session sees it: the main frame's navigation events, the
 * bridge's isolated context and IPC, the app's loads.
 */
export class CefPage {
  readonly #session: CdpSession;
  readonly #ready: Promise<void>;
  // Readiness is the main frame's isolated context: gone at a commit, back with the new bridge.
  // Its numeric id is a per-renderer counter, which after a process swap can name another context.
  readonly #bridge = new RendererBridge((json) => {
    const context = this.#contexts.current;
    if (context !== undefined) {
      this.#fireAndForget('Runtime.evaluate', {
        expression: dispatchScript(json),
        uniqueContextId: context.uniqueId,
      });
    }
  });
  readonly #envelopeListeners = new Listeners<string>();
  readonly #navigationListeners = new Listeners<NativeNavigationEvent>();
  readonly #appNavigations = new AppNavigations();
  #willNavigate: ((url: string) => boolean) | undefined;
  #onCloseRequest: (() => void) | undefined;
  readonly #startDrag: (() => void) | undefined;
  readonly #contexts = new BridgeContexts({
    ready: () => this.#bridge.markReady(),
    gone: () => this.#bridge.reset(),
    call: (name, payload) => {
      if (name === BINDING) {
        this.#envelopeListeners.emit(String(payload));
      } else if (name === CLOSE_BINDING) {
        this.#onCloseRequest?.();
      } else if (name === WINDOW_BINDING && isDragOp(String(payload))) {
        this.#startDrag?.();
      }
    },
  });
  #title = '';
  #url = '';
  #booted = false;
  #arm: () => void = () => undefined;
  /** The bootstrap about:blank is shown until the app's first page commits. */
  #onBootstrap: boolean;
  /** It is still history entry 0, until that page loads. */
  #bootstrapEntry = false;

  /** Electron's `webPreferences.sandbox: false`: Blink may load remote http(s) content. */
  readonly remoteAllowed: boolean;

  /** A popup's browser starts on its own page, with no bootstrap document before it. */
  constructor(session: CdpSession, options: NativeWindowOptions, role: PageRole = {}) {
    this.#session = session;
    this.#startDrag = role.startDrag;
    this.remoteAllowed = options.sandbox === false;
    this.#onBootstrap = role.popup !== true;
    this.#listen();
    const scripts = documentScripts(options);
    this.#ready = new Promise<void>((resolve) => {
      this.#arm = resolve;
    })
      .then(() =>
        Promise.all([
          session.call('Page.getFrameTree').then((tree) => this.#nameMainFrame(tree, role)),
          session.call('Runtime.enable'),
          session.call('Page.enable'),
          ...[BINDING, CLOSE_BINDING, WINDOW_BINDING].map((name) =>
            session.call('Runtime.addBinding', { name, executionContextName: PRELOAD_WORLD_NAME }),
          ),
          // A same-origin popup keeps its initial empty document's window, so no new document
          // starts: its scripts run in that window now. Never a bootstrap's: it would run the
          // preload there.
          ...scripts.map((script) =>
            session.call('Page.addScriptToEvaluateOnNewDocument', {
              ...script,
              ...(role.popup === true ? { runImmediately: true } : {}),
            }),
          ),
        ]),
      )
      .then(() => undefined);
    this.#ready.catch((error: unknown) => log.error('DevTools setup failed', error));
  }

  /**
   * The browser's own first document (the about:blank createCefBrowser starts on) stopped
   * loading: arm the session now, so none of that document's events, scripts or IPC pass for the
   * app's page, and send the loads waiting for it. A popup boots once adopted. Idempotent.
   */
  boot(): void {
    this.#booted = true;
    this.#arm();
  }

  #listen(): void {
    const isMain = (params: CdpParams): boolean => params['frameId'] === this.#contexts.mainFrameId;
    this.#session.on('Page.frameStartedLoading', (p) => {
      if (isMain(p)) {
        this.#emit({ type: 'did-start-loading' });
      }
    });
    this.#session.on('Page.frameNavigated', (p) => {
      const frame = p['frame'] as
        | { parentId?: unknown; url?: unknown; urlFragment?: unknown }
        | undefined;
      if (frame !== undefined && frame.parentId === undefined) {
        this.#url = `${String(frame.url ?? '')}${String(frame.urlFragment ?? '')}`;
        this.#emit({ type: 'did-navigate' });
        if (this.#onBootstrap) {
          this.#onBootstrap = false;
          this.#bootstrapEntry = true;
        }
      }
    });
    this.#session.on('Page.navigatedWithinDocument', (p) => {
      if (isMain(p)) {
        this.#url = String(p['url'] ?? this.#url);
      }
    });
    this.#session.on('Page.domContentEventFired', () => this.#emit({ type: 'dom-ready' }));
    this.#session.on('Page.loadEventFired', () => {
      // Else canGoBack() is true on the first page. Not at the commit, which the renderer
      // reports before the browser has the entry (the reset pruned nothing), and never sent from
      // inside CEF's observer dispatch (a Chromium reentrancy CHECK): the queued send still runs
      // before code awaiting this load.
      if (this.#bootstrapEntry) {
        this.#bootstrapEntry = false;
        this.#fireAndForget('Page.resetNavigationHistory', {});
      }
      this.#emit({ type: 'did-finish-load' });
    });
    this.#session.on('Page.frameStoppedLoading', (p) => {
      if (isMain(p)) {
        this.#emit({ type: 'did-stop-loading' });
      }
    });
    this.#session.on('Runtime.executionContextCreated', (p) => this.#contexts.created(p));
    this.#session.on('Runtime.executionContextDestroyed', (p) => this.#contexts.destroyed(p));
    this.#session.on('Runtime.executionContextsCleared', () => this.#contexts.cleared());
    this.#session.on('Runtime.bindingCalled', (p) => this.#contexts.called(p));
  }

  #nameMainFrame(tree: CdpParams, role: { readonly popup?: boolean }): void {
    const frame = (
      tree['frameTree'] as { frame?: { id?: unknown; url?: unknown; urlFragment?: unknown } }
    )?.frame;
    // A popup may have committed its page before the session could see it.
    if (role.popup === true && this.#url === '' && typeof frame?.url === 'string') {
      this.#url = `${frame.url}${String(frame.urlFragment ?? '')}`;
    }
    this.#contexts.nameMainFrame(typeof frame?.id === 'string' ? frame.id : '');
  }

  /** CEF's on_before_browse, for every frame and redirect; `false` cancels the navigation. */
  allowsNavigation(url: string, isMainFrame: boolean, transition: number, isRedirect: boolean) {
    if (!this.mayLoad(url)) {
      return false;
    }
    return !isMainFrame || isRedirect || this.#allowsMainFrameNavigation(url, transition);
  }

  /** Will-navigate's say over a main-frame navigation; history steps and the app's loads go ahead. */
  #allowsMainFrameNavigation(url: string, transition: number): boolean {
    if (!this.#booted) {
      return true;
    }
    const history =
      (transition & TRANSITION.forwardBackFlag) !== 0 ||
      (transition & TRANSITION.sourceMask) === TRANSITION.reload;
    if (!history && !this.#appNavigations.claim(url) && this.#willNavigate?.(url) === false) {
      return false;
    }
    this.#emit({ type: 'did-start-navigation', url });
    return true;
  }

  /** CEF's title callback; '' is a page with no title. CEF reports the bootstrap's late. */
  titleChanged(title: string): void {
    if (!this.#onBootstrap) {
      this.#title = title;
      this.#emit({ type: 'page-title-updated', title });
    }
  }

  /** CEF's main-frame load error. */
  loadFailed(errorCode: number, errorDescription: string, url: string): void {
    if (this.#booted) {
      this.#emit({ type: 'did-fail-load', errorCode, errorDescription, url });
    }
  }

  #emit(event: NativeNavigationEvent): void {
    this.#navigationListeners.emit(event);
  }

  /** A DevTools call once the session is set up. */
  call(method: string, params: CdpParams = {}): Promise<CdpParams> {
    return this.#ready.then(() => this.#session.call(method, params));
  }

  #fireAndForget(method: string, params: CdpParams): void {
    this.call(method, params).catch((error: unknown) => log.warn(`${method} failed`, error));
  }

  /** Whether this window may load `url` (remote http(s) only with its sandbox off). */
  mayLoad(url: string): boolean {
    return mayLoad(url, this.remoteAllowed);
  }

  loadURL(url: string): void {
    if (!this.mayLoad(url)) {
      const event = {
        type: 'did-fail-load',
        errorCode: ERR_BLOCKED_BY_CLIENT,
        errorDescription: REMOTE_REFUSED,
        url,
      } as const;
      // A failure reported later, as any load's: the app's load promise exists by then.
      queueMicrotask(() => this.#emit(event));
      return;
    }
    this.#appNavigations.expect(url);
    this.#fireAndForget('Page.navigate', { url });
  }

  getURL(): string {
    return this.#url;
  }

  getTitle(): string {
    return this.#title;
  }

  /** The completion value of `code` in the main world; a throw or a rejected Promise rejects. */
  async evaluate(code: string): Promise<unknown> {
    const response = await this.call('Runtime.evaluate', {
      expression: code,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    const details = response['exceptionDetails'] as
      | { text?: string; exception?: { description?: string } }
      | undefined;
    if (details !== undefined) {
      throw new Error(details.exception?.description ?? details.text ?? 'executeJavaScript failed');
    }
    return jsonResult(response['result'] as RemoteObject | undefined);
  }

  setUserAgent(userAgent: string): void {
    this.#fireAndForget('Emulation.setUserAgentOverride', { userAgent });
  }

  sendInputEvent(event: NativeInputEvent): void {
    const input = toCdpInput(event);
    this.#fireAndForget(input.method, input.params);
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

  /** The page called window.close(); one registration. */
  onCloseRequest(callback: () => void): void {
    this.#onCloseRequest = callback;
  }
}
