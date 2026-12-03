import { EventEmitter } from 'node:events';
import { InvalidArgumentError } from '../../common/errors';
import { markHandled } from '../../common/report-error';
import { encodeEnvelope } from '../ipc/ipc-protocol';
import { warnInert } from '../member-shims';
import type { NativeInputEvent, NativeWebContents } from '../platform/native';
import { app } from './app';
import { type NativeImage, nativeImage } from './native-image';
import { protocol } from './protocol';
import { decidePermissionRequest, notePermissionsUnasked, type Session, session } from './session';
import { buildInsertCssScript, buildRemoveCssScript } from './web-contents-css';
import { assertValidInputEvent } from './web-contents-input';
import { allowNavigation, emitNavigationEvent } from './web-contents-events';
import { routeRendererEnvelope } from './web-contents-ipc';
import { fileUrlFor, type LoadFileOptions, LoadTracker } from './web-contents-load';
import { type WindowOpenHandler, windowOpenCallback } from './window-open';

export type { LoadFileOptions } from './web-contents-load';

/** Electron's error for a call on a destroyed window or web contents. */
export const objectDestroyedError = (): TypeError => new TypeError('Object has been destroyed');

let nextId = 1;

/** @internal */
export const resetWebContentsIdsForTesting = (): void => {
  nextId = 1;
};

// Filled by WebContents' static block, so the window's teardown signal is no public member.
let markDestroyed: (contents: WebContents) => void;

/** Called when the owning window closes. @internal */
export const markWebContentsDestroyed = (contents: WebContents): void => markDestroyed(contents);

/** Electron's `webContents`; construction wires its view to `ipcMain` (D025). */
export class WebContents extends EventEmitter {
  /** Process-unique and never reused within a run. */
  readonly id: number;
  readonly #view: NativeWebContents;
  #cssCounter = 0;
  #zoomFactor = 1;
  #userAgent: string | undefined;
  readonly #loads = new LoadTracker();
  readonly #devTools: boolean;
  #devToolsOpen = false;
  #destroyed = false;
  #windowOpenHandler: WindowOpenHandler | undefined;

  static {
    markDestroyed = (contents) => {
      contents.#destroyed = true;
      contents.#loads.destroy();
    };
  }

  /** `devTools` is the window's `webPreferences.devTools`. */
  constructor(native: NativeWebContents, options: { readonly devTools?: boolean } = {}) {
    super();
    this.id = nextId;
    nextId += 1;
    this.#view = native;
    this.#devTools = options.devTools !== false;
    native.onRendererEnvelope((json) =>
      routeRendererEnvelope(this, json, (reply) => this.#view.sendEnvelopeToRenderer(reply)),
    );
    if (native.onPermissionRequest === undefined) {
      notePermissionsUnasked(this.session);
    } else {
      native.onPermissionRequest((request, decide) =>
        decidePermissionRequest(this, request, decide),
      );
    }
    native.onNavigation((event) => {
      if (this.#destroyed) {
        return;
      }
      this.#loads.observe(event);
      emitNavigationEvent(this, event);
    });
    native.onWillNavigate((url) => this.#destroyed || allowNavigation(this, url));
    native.onWindowOpen(windowOpenCallback(this, () => this.#windowOpenHandler));
  }

  /** Always `session.defaultSession`: there is one session. */
  get session(): Session {
    return session.defaultSession;
  }

  get #native(): NativeWebContents {
    if (this.#destroyed) {
      throw objectDestroyedError();
    }
    return this.#view;
  }

  /** Settles on the main frame's load, rejecting with Electron's `errno`/`code`/`url`; safe to ignore. */
  loadURL(url: string): Promise<void> {
    const native = this.#native;
    const loaded = this.#loads.begin(url, native.getURL(), protocol.getRegisteredSchemes());
    if (URL.canParse(url)) {
      native.loadURL(url);
    }
    return loaded;
  }

  /** Relative to `app.getAppPath()`; percent-encoded, so a fragment goes in `options.hash`. */
  loadFile(filePath: string, options?: LoadFileOptions): Promise<void> {
    return this.loadURL(fileUrlFor(filePath, app.getAppPath(), options));
  }

  /** `''` before the first navigation. */
  getURL(): string {
    return this.#native.getURL();
  }

  getTitle(): string {
    return this.#native.getTitle();
  }

  /** True from a `loadURL` or `loadFile` call until that load stops, as in Electron. */
  isLoading(): boolean {
    return this.#loads.loading;
  }

  reload(): void {
    const native = this.#native;
    this.#loads.supersede(native.getURL());
    native.reload();
  }

  reloadIgnoringCache(): void {
    const native = this.#native;
    this.#loads.supersede(native.getURL());
    native.reloadIgnoringCache();
  }

  stop(): void {
    this.#native.stop();
    this.#loads.stop();
  }

  goBack(): void {
    const native = this.#native;
    if (native.canGoBack()) {
      this.#loads.supersede(native.getURL());
    }
    native.goBack();
  }

  goForward(): void {
    const native = this.#native;
    if (native.canGoForward()) {
      this.#loads.supersede(native.getURL());
    }
    native.goForward();
  }

  canGoBack(): boolean {
    return this.#native.canGoBack();
  }

  canGoForward(): boolean {
    return this.#native.canGoForward();
  }

  /**
   * Resolves to the script's COMPLETION value, a returned Promise awaited, copied as JSON copies
   * it (a Map arrives as `{}`). Waits for the current load to stop first, as Electron; rejects if
   * the page navigates away or the window closes before the result arrives. Ignoring it is safe.
   */
  executeJavaScript(code: string): Promise<unknown> {
    return markHandled(this.#execute(code));
  }

  async #execute(code: string): Promise<unknown> {
    const native = this.#native;
    // Only a load in flight is waited for: a page that never loaded (a refused popup) runs in its
    // blank document at once, as Electron's main frame does, instead of waiting forever.
    if (this.#loads.loading) {
      await this.#loads.idle();
    }
    return this.#loads.track(native.executeJavaScript(code));
  }

  /** macOS and Linux; Windows rejects (WinCairo has no page-to-PDF call). */
  async printToPDF(): Promise<Buffer> {
    return Buffer.from(await this.#native.printToPDF());
  }

  /** macOS and Linux; Windows rejects (WinCairo has no UI-process snapshot). */
  async capturePage(): Promise<NativeImage> {
    return nativeImage.createFromBuffer(await this.#native.capturePage());
  }

  /** Resolves to the key {@link removeInsertedCSS} needs to remove the sheet; ignoring it is safe. */
  insertCSS(css: string): Promise<string> {
    this.#cssCounter += 1;
    const key = `bunmaska-inserted-css-${this.id}-${this.#cssCounter}`;
    return markHandled(this.#cssScript(buildInsertCssScript(key, css)).then(() => key));
  }

  removeInsertedCSS(key: string): Promise<void> {
    return markHandled(this.#cssScript(buildRemoveCssScript(key)));
  }

  /** At once, as Electron's: unlike executeJavaScript, no wait for the load. */
  async #cssScript(script: string): Promise<void> {
    await this.#loads.track(this.#native.executeJavaScript(script));
  }

  /** `1` is 100%. */
  setZoomFactor(factor: number): void {
    if (!Number.isFinite(factor) || factor <= 0) {
      throw new InvalidArgumentError("'zoomFactor' must be a double greater than 0.0");
    }
    this.#native.setZoomFactor(factor);
    this.#zoomFactor = factor;
  }

  getZoomFactor(): number {
    return this.#zoomFactor;
  }

  /** Inert, warned once: pinch zoom follows WebKit's own default. */
  setVisualZoomLevelLimits(_minimumLevel: number, _maximumLevel: number): Promise<void> {
    warnInert('webContents.setVisualZoomLevelLimits');
    return Promise.resolve();
  }

  /** `0` is 100%; Electron's `zoomFactor = 1.2 ** zoomLevel`. */
  setZoomLevel(level: number): void {
    this.setZoomFactor(1.2 ** level);
  }

  getZoomLevel(): number {
    return Math.log(this.#zoomFactor) / Math.log(1.2);
  }

  /** Applies to SUBSEQUENT navigations on this view only. */
  setUserAgent(userAgent: string): void {
    this.#userAgent = userAgent;
    this.#native.setUserAgent(userAgent);
  }

  /** The session's until set. */
  getUserAgent(): string {
    return this.#userAgent ?? this.session.getUserAgent();
  }

  /** An `isTrusted` event via the engine: Windows and Blink; WebKit on macOS and Linux throws. */
  sendInputEvent(event: NativeInputEvent): void {
    assertValidInputEvent(event);
    this.#native.sendInputEvent(event);
  }

  /** Decides each window the page opens; with none set every one opens, as in Electron. */
  setWindowOpenHandler(handler: WindowOpenHandler): void {
    this.#windowOpenHandler = handler;
  }

  /** Best-effort; does nothing when the window's `webPreferences.devTools` is `false`. */
  openDevTools(): void {
    const native = this.#native;
    if (this.#devTools) {
      native.openDevTools();
      this.#devToolsOpen = true;
    }
  }

  /** Best-effort. */
  closeDevTools(): void {
    this.#native.closeDevTools();
    this.#devToolsOpen = false;
  }

  toggleDevTools(): void {
    if (this.#devToolsOpen) {
      this.closeDevTools();
    } else {
      this.openDevTools();
    }
  }

  /** Tracks only Bunmaska's own open/close calls, not the user's. */
  isDevToolsOpened(): boolean {
    return this.#devToolsOpen;
  }

  isDestroyed(): boolean {
    return this.#destroyed;
  }

  /** Received by `ipcRenderer.on` in the renderer. */
  send(channel: string, ...args: readonly unknown[]): void {
    this.#native.sendEnvelopeToRenderer(encodeEnvelope({ kind: 'send', channel, args }));
  }
}
