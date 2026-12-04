import { createLogger } from '../../../common/logger';
import type { NativeInputEvent, NativeNavigationEvent, NativeWindowOptions } from '../native';
import { AppNavigations, Listeners, RendererBridge } from '../seam-state';
import { dispatchScript, PRELOAD_WORLD_NAME } from '../web-scripts';
import type { CdpParams, CdpSession } from './cef-devtools';
import { TRANSITION } from './cef-ffi';
import { toCdpInput } from './cef-input';
import { BINDING, CLOSE_BINDING, documentScripts } from './cef-page-scripts';

const log = createLogger('cef-web-contents');

type Context = { readonly id: number; readonly uniqueId: string };
type BindingCall = { readonly context: unknown; readonly name: unknown; readonly payload: unknown };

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
  /** Every bridge-world context by frame: a popup's runs before its main frame is named. */
  readonly #bridgeWorlds = new Map<string, Context>();
  #bridgeContext: Context | undefined;
  /** Binding calls made before the main frame is named, replayed from its context only. */
  readonly #earlyCalls: BindingCall[] = [];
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
    })
      .then(() =>
        Promise.all([
          session.call('Page.getFrameTree').then((tree) => this.#nameMainFrame(tree, role)),
          session.call('Runtime.enable'),
          session.call('Page.enable'),
          ...[BINDING, CLOSE_BINDING].map((name) =>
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
      const context = p['context'] as Context & { name: string; auxData?: { frameId?: string } };
      const frame = context.auxData?.frameId;
      if (context.name === PRELOAD_WORLD_NAME && frame !== undefined) {
        this.#bridgeWorlds.set(frame, { id: context.id, uniqueId: context.uniqueId });
        this.#adoptBridge();
      }
    });
    this.#session.on('Runtime.executionContextDestroyed', (p) => {
      const unique = p['executionContextUniqueId'];
      for (const [frame, context] of this.#bridgeWorlds) {
        if (
          unique === undefined
            ? p['executionContextId'] === context.id
            : unique === context.uniqueId
        ) {
          this.#bridgeWorlds.delete(frame);
          if (context === this.#bridgeContext) {
            this.#bridgeContext = undefined;
            this.#bridge.reset();
          }
        }
      }
    });
    this.#session.on('Runtime.executionContextsCleared', () => {
      this.#bridgeWorlds.clear();
      this.#bridgeContext = undefined;
      this.#bridge.reset();
    });
    this.#session.on('Runtime.bindingCalled', (p) => {
      const call = { context: p['executionContextId'], name: p['name'], payload: p['payload'] };
      if (this.#mainFrameId === '') {
        this.#earlyCalls.push(call);
      } else {
        this.#onBindingCall(call);
      }
    });
  }

  #nameMainFrame(tree: CdpParams, role: { readonly popup?: boolean }): void {
    const frame = (
      tree['frameTree'] as { frame?: { id?: unknown; url?: unknown; urlFragment?: unknown } }
    )?.frame;
    this.#mainFrameId = typeof frame?.id === 'string' ? frame.id : '';
    // A popup may have committed its page before the session could see it.
    if (role.popup === true && this.#url === '' && typeof frame?.url === 'string') {
      this.#url = `${frame.url}${String(frame.urlFragment ?? '')}`;
    }
    this.#adoptBridge();
    for (const call of this.#earlyCalls.splice(0)) {
      this.#onBindingCall(call);
    }
  }

  #adoptBridge(): void {
    const context = this.#bridgeWorlds.get(this.#mainFrameId);
    if (context !== undefined && context !== this.#bridgeContext) {
      this.#bridgeContext = context;
      this.#bridge.markReady();
    }
  }

  // Sub-frames run none of the scripts, but their isolated worlds have the binding too. The
  // event names its context only by number.
  #onBindingCall(call: BindingCall): void {
    if (call.context !== this.#bridgeContext?.id) {
      return;
    }
    if (call.name === BINDING) {
      this.#envelopeListeners.emit(String(call.payload));
    } else if (call.name === CLOSE_BINDING) {
      this.#onCloseRequest?.();
    }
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
