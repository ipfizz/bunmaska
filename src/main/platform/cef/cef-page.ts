import { createLogger } from '../../../common/logger';
import type { NativeInputEvent, NativeNavigationEvent, NativeWindowOptions } from '../native';
import { AppNavigations, Listeners, RendererBridge } from '../seam-state';
import {
  dispatchScript,
  IPC_HANDLER_NAME,
  injectedScripts,
  PRELOAD_WORLD_NAME,
} from '../web-scripts';
import type { CdpParams, CdpSession } from './cef-devtools';
import { TRANSITION } from './cef-ffi';
import { toCdpInput } from './cef-input';

const log = createLogger('cef-web-contents');

const BINDING = '__bunmaskaPost';
const CLOSE_BINDING = '__bunmaskaClose';
const CLOSE_EVENT = '__bunmaska_close';

/**
 * Chromium has no WKScriptMessageHandler: the isolated world gets a CDP binding instead,
 * behind the `webkit.messageHandlers` shape the shared bootstrap captures, so it runs first.
 */
const BINDING_SHIM = `(function(){var g=globalThis;g.webkit={messageHandlers:{${IPC_HANDLER_NAME}:{postMessage:function(s){g.${BINDING}(s);}}}};})();`;

/**
 * Blink marks a page closing at its first window.close(), so after a `close` listener's veto every
 * later call would do nothing: the page's close() asks main through the bridge instead, each time.
 */
const CLOSE_PAGE = `var d = document, E = CustomEvent, send = EventTarget.prototype.dispatchEvent;
window.close = function close() { send.call(d, new E(${JSON.stringify(CLOSE_EVENT)})); };`;
const CLOSE_ISOLATED = `var g = globalThis, ask = g.${CLOSE_BINDING};
var close = function () { ask(''); };
document.addEventListener(${JSON.stringify(CLOSE_EVENT)}, close);
g.close = close;`;

/**
 * CDP runs a document-start script in every frame, so each returns at once in a sub-frame: the
 * preload and bridge are main-frame only, as Electron's `nodeIntegrationInSubFrames: false`.
 */
const topFrameOnly = (source: string): string =>
  `(function () {\nif (window !== window.top) { return; }\n${source}\n})();`;

/**
 * Each script is its own registration, in order, so a preload's syntax error cannot take the
 * bridge down with it. `dom-ready` comes from CDP, so no notifier is injected.
 */
const documentScripts = (
  options: NativeWindowOptions,
): ReadonlyArray<{ readonly source: string; readonly worldName?: string }> => {
  const scripts = injectedScripts({
    preloadScript: options.preloadScript,
    frame: options.frame,
    domReadyWorld: 'none',
  });
  return [
    ...[BINDING_SHIM, CLOSE_ISOLATED, ...scripts.isolated].map((source) => ({
      source: topFrameOnly(source),
      worldName: PRELOAD_WORLD_NAME,
    })),
    ...[CLOSE_PAGE, ...scripts.page].map((source) => ({ source: topFrameOnly(source) })),
  ];
};

type RemoteObject = {
  readonly type?: string;
  readonly value?: unknown;
  readonly unserializableValue?: string;
};

/**
 * A by-value result as the seam's JSON copy has it: CDP sends NaN, the infinities, -0 and BigInt
 * as `unserializableValue` and no `value`, which read as undefined.
 */
const jsonResult = (result: RemoteObject | undefined): unknown => {
  const unserializable = result?.unserializableValue;
  if (unserializable === undefined) {
    return result?.value;
  }
  if (result?.type === 'bigint') {
    throw new Error('result is not JSON-serializable: Do not know how to serialize a BigInt');
  }
  return unserializable === '-0' ? 0 : null;
};

/**
 * A CEF browser's page as its DevTools session sees it: the main frame's navigation events, the
 * bridge's isolated context and IPC, the app's loads. No CEF pointer, so it is unit-tested.
 */
export class CefPage {
  readonly #session: CdpSession;
  readonly #ready: Promise<void>;
  // Readiness is the main frame's isolated context: gone at a commit, back with the new bridge.
  // Its numeric id is a per-renderer counter, which after a process swap can name another context.
  readonly #bridge = new RendererBridge((json) => {
    const context = this.#bridgeContext;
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
  #mainFrameId = '';
  #bridgeContext: { readonly id: number; readonly uniqueId: string } | undefined;
  #title = '';
  #url = '';
  #booted = false;
  #arm: () => void = () => undefined;
  /** The bootstrap about:blank is shown until the app's first page commits. */
  #onBootstrap: boolean;
  /** It is still history entry 0, until that page loads. */
  #bootstrapEntry = false;

  /** A popup's browser starts on its own page, with no bootstrap document before it. */
  constructor(
    session: CdpSession,
    options: NativeWindowOptions,
    role: { readonly popup?: boolean } = {},
  ) {
    this.#session = session;
    this.#onBootstrap = role.popup !== true;
    this.#listen();
    const scripts = documentScripts(options);
    this.#ready = new Promise<void>((resolve) => {
      this.#arm = resolve;
    }).then(() =>
      Promise.all([
        session.call('Runtime.enable'),
        session.call('Page.enable'),
        ...[BINDING, CLOSE_BINDING].map((name) =>
          session.call('Runtime.addBinding', { name, executionContextName: PRELOAD_WORLD_NAME }),
        ),
        ...scripts.map((script) => session.call('Page.addScriptToEvaluateOnNewDocument', script)),
        session.call('Page.getFrameTree').then((tree) => {
          const frame = (tree['frameTree'] as { frame?: { id?: unknown } } | undefined)?.frame;
          this.#mainFrameId = typeof frame?.id === 'string' ? frame.id : '';
        }),
      ]).then(() => undefined),
    );
    this.#ready.catch((error: unknown) => log.error('DevTools setup failed', error));
  }

  /**
   * The browser's own first document (D048's about:blank, which arms nothing) stopped loading:
   * arm the session now, so none of that document's events, scripts or IPC pass for the app's
   * page, and send the loads waiting for it. Idempotent.
   */
  boot(): void {
    this.#booted = true;
    this.#arm();
  }

  #listen(): void {
    const isMain = (params: CdpParams): boolean => params['frameId'] === this.#mainFrameId;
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
    this.#session.on('Runtime.executionContextCreated', (p) => {
      const context = p['context'] as {
        id: number;
        uniqueId: string;
        name: string;
        auxData?: { frameId?: string };
      };
      if (context.name === PRELOAD_WORLD_NAME && context.auxData?.frameId === this.#mainFrameId) {
        this.#bridgeContext = { id: context.id, uniqueId: context.uniqueId };
        this.#bridge.markReady();
      }
    });
    this.#session.on('Runtime.executionContextDestroyed', (p) => {
      const unique = p['executionContextUniqueId'];
      const context = this.#bridgeContext;
      if (
        context !== undefined &&
        (unique === undefined
          ? p['executionContextId'] === context.id
          : unique === context.uniqueId)
      ) {
        this.#bridgeContext = undefined;
        this.#bridge.reset();
      }
    });
    this.#session.on('Runtime.executionContextsCleared', () => {
      this.#bridgeContext = undefined;
      this.#bridge.reset();
    });
    // Sub-frames run none of the scripts, but their isolated worlds have the binding too. The
    // event names its context only by number.
    this.#session.on('Runtime.bindingCalled', (p) => {
      if (p['executionContextId'] !== this.#bridgeContext?.id) {
        return;
      }
      if (p['name'] === BINDING) {
        this.#envelopeListeners.emit(String(p['payload']));
      } else if (p['name'] === CLOSE_BINDING) {
        this.#onCloseRequest?.();
      }
    });
  }

  /** Will-navigate's say over a main-frame navigation; history steps and the app's loads go ahead. */
  allowsMainFrameNavigation(url: string, transition: number): boolean {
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

  loadURL(url: string): void {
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
