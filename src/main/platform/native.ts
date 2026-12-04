// The backend seam (D024): plain TS values and callbacks; a native handle crosses only as an
// opaque bigint (popupMenu). This JSDoc is the contract every backend implements.

/** Screen or content coordinates. */
export type Rect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

/** A request to a `protocol.handle` scheme, as the engine sent it. */
export type NativeProtocolRequest = {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  /** Absent when the request has none. */
  readonly body?: Uint8Array;
};

export type BuiltProtocolResponse = {
  readonly status: number;
  /** Lowercase names; `content-type` always present. */
  readonly headers: Readonly<Record<string, string>>;
  readonly bytes: Uint8Array;
  /** The `content-type` value, for engines that take it apart from the headers. */
  readonly mimeType: string;
};

/** The `protocol.handle` schemes at window creation, served through `dispatch`. */
export type NativeProtocol = {
  readonly schemes: readonly string[];
  /** Never rejects; `undefined` fails the request with a network error. A backend answers later. */
  readonly dispatch: (request: NativeProtocolRequest) => Promise<BuiltProtocolResponse | undefined>;
};

export type NativeWindowOptions = {
  /** The window's outer (frame) size, as Electron's, unless {@link useContentSize}. */
  readonly width: number;
  readonly height: number;
  /** `width` and `height` size the web page instead; default `false`. macOS only. */
  readonly useContentSize?: boolean;
  readonly title: string;
  readonly show: boolean;
  /** Default `true`. */
  readonly resizable?: boolean;
  /** `false` is frameless; default `true`. */
  readonly frame?: boolean;
  /** Default `false`. */
  readonly fullscreen?: boolean;
  /**
   * User preload SOURCE (never a path, D024), injected at document-start after the bridge
   * bootstrap. Main frame only on every backend, as Electron's `nodeIntegrationInSubFrames: false`.
   */
  readonly preloadScript?: string;
  /** Read once: a scheme handled after the window exists is not served by it (Electron's rule too). */
  readonly protocol?: NativeProtocol;
  /**
   * Electron's `webPreferences.sandbox`; default `true`. `false` lets an engine with no renderer
   * sandbox (Blink, D048) load remote http(s) content, which it otherwise refuses.
   */
  readonly sandbox?: boolean;
};

/** Maps 1:1 to the Electron `webContents` event of the main frame. */
export type NativeNavigationEvent =
  /** A main-frame navigation starts, to `url`; right before its `did-start-loading`. */
  | { readonly type: 'did-start-navigation'; readonly url: string }
  | { readonly type: 'did-start-loading' }
  | { readonly type: 'did-stop-loading' }
  | { readonly type: 'dom-ready' }
  | { readonly type: 'did-navigate' }
  | { readonly type: 'did-finish-load' }
  | {
      readonly type: 'did-fail-load';
      /** A Chromium net error where webkit-net-errors.ts maps the engine's (`-3` for a cancel). */
      readonly errorCode: number;
      readonly errorDescription: string;
      /** The URL that failed to load; `''` when the engine does not say. */
      readonly url: string;
    }
  /** The page's `<title>` or `document.title` changed; `''` when it has none. */
  | { readonly type: 'page-title-updated'; readonly title: string }
  /** The engine's web content process died (a crash, out of memory); the page stays blank until a load. */
  | { readonly type: 'render-process-gone' };

/** Electron's `disposition`: how the page asked for a new window. */
export type WindowOpenDisposition =
  | 'default'
  | 'foreground-tab'
  | 'background-tab'
  | 'new-window'
  | 'other';

/** A page's `window.open`, `target=_blank` link or form, asked before anything opens. */
export type NativeWindowOpenRequest = {
  readonly url: string;
  /** Rebuilt from the engine's parse: `left`, `top`, `width` and `height` only. */
  readonly features?: string;
  readonly disposition?: WindowOpenDisposition;
  /**
   * Builds the popup's window from the engine's own configuration, at most once and only while
   * the callback runs: the engine then loads `url` there itself and the page's WindowProxy and
   * `window.opener` work. Not called, the page's request is refused. Absent where the engine
   * cannot host a popup, which refuses every one.
   */
  readonly createWindow?: (options: NativeWindowOptions) => NativeWindow;
};

/** A page asking for something the engine gates, in Electron's permission names. */
export type NativePermissionRequest = {
  readonly permission:
    | 'media'
    | 'display-capture'
    | 'geolocation'
    | 'notifications'
    | 'clipboard-read'
    | 'midiSysex'
    | 'pointerLock'
    | 'keyboardLock'
    | 'idle-detection'
    | 'window-management'
    | 'storage-access'
    | 'top-level-storage-access'
    | 'fileSystem'
    | 'mediaKeySystem'
    | 'unknown';
  readonly requestingUrl: string;
  readonly isMainFrame: boolean;
  readonly mediaTypes?: ReadonlyArray<'video' | 'audio'>;
};

export type MouseButton = 'left' | 'middle' | 'right';

/** Electron's `MouseInputEvent` subset; logical pixels from the web view's top-left. */
export type MouseInputEvent = {
  readonly type: 'mouseDown' | 'mouseUp' | 'mouseMove';
  readonly x: number;
  readonly y: number;
  /** Default `left`; ignored for `mouseMove`. */
  readonly button?: MouseButton;
};

/** Electron's `KeyboardInputEvent` subset; `keyCode` is an accelerator key (`'a'`, `'Enter'`). */
export type KeyboardInputEvent = {
  readonly type: 'keyDown' | 'keyUp' | 'char';
  readonly keyCode: string;
};

export type NativeInputEvent = MouseInputEvent | KeyboardInputEvent;

/**
 * The web view in a window. Every `on*` registration appends, never replaces: the api layer
 * registers several per view (browser-window derives `ready-to-show` from `onNavigation`).
 */
export interface NativeWebContents {
  /** Any URL WebKit loads, registered custom schemes included. */
  loadURL(url: string): void;
  /** @internal Test hook; no api-layer caller. */
  loadHTML(html: string, baseUrl?: string): void;
  /** `''` before the first navigation. */
  getURL(): string;
  /** `''` if the page has none. */
  getTitle(): string;
  reload(): void;
  reloadIgnoringCache(): void;
  stop(): void;
  goBack(): void;
  goForward(): void;
  canGoBack(): boolean;
  canGoForward(): boolean;
  /**
   * Runs in the page world and resolves to the completion value, copied as JSON copies it (a Map
   * arrives as `{}`, NaN as `null`); a throw, a rejected Promise or a cyclic result rejects.
   */
  executeJavaScript(code: string): Promise<unknown>;
  /** PDF bytes; rejects on Windows (WinCairo has no page-to-PDF call). */
  printToPDF(): Promise<Uint8Array>;
  /** PNG bytes; rejects on Windows (WinCairo has no UI-process snapshot). */
  capturePage(): Promise<Uint8Array>;
  /** Best-effort. */
  openDevTools(): void;
  /** Best-effort. */
  closeDevTools(): void;
  /** `1` is 100%. */
  setZoomFactor(factor: number): void;
  /** Applies to subsequent navigations. */
  setUserAgent(userAgent: string): void;
  /**
   * Delivered through the engine's input path, so the page sees `isTrusted === true`, which a
   * script-dispatched event cannot fake. Windows and Blink; WebKit on macOS and Linux throws.
   */
  sendInputEvent(event: NativeInputEvent): void;
  /** Delivers a raw JSON envelope to the renderer's bridge, held until it runs (seam-state.ts). */
  sendEnvelopeToRenderer(envelopeJson: string): void;
  onRendererEnvelope(callback: (envelopeJson: string) => void): void;
  onNavigation(callback: (event: NativeNavigationEvent) => void): void;
  /**
   * Electron's will-navigate: asked about a main-frame navigation the page or the user starts (a
   * link, a form, `location`), never about the app's own loads and reloads, redirects or iframes;
   * `false` cancels it. One registration. macOS and Blink ask before the request; Linux and
   * Windows as the load starts (the engine names no frame before), stopping it before it
   * commits, so they also ask about history steps, the app's goBack and goForward included.
   */
  onWillNavigate(callback: (url: string) => boolean): void;
  /** Asked about every window the page asks for, synchronously; one registration. */
  onWindowOpen(callback: (request: NativeWindowOpenRequest) => void): void;
  /**
   * The engine asks before granting a page a permission; `decide` runs once, and `undefined`
   * keeps the engine's own answer. Optional: macOS asks for the camera and microphone only; Blink
   * asks for every permission and, having no prompt of its own, grants on `undefined` (Electron's
   * default).
   */
  onPermissionRequest?(
    callback: (
      request: NativePermissionRequest,
      decide: (granted: boolean | undefined) => void,
    ) => void,
  ): void;
}

/**
 * Non-preventable `BrowserWindow` events of the same name. The vetoable `close` flows through
 * {@link NativeWindow.onClose} and the final `closed` through {@link NativeWindow.onClosed}.
 */
export type WindowEventType =
  | 'focus'
  | 'blur'
  | 'show'
  | 'hide'
  | 'resize'
  | 'move'
  | 'maximize'
  | 'unmaximize'
  | 'minimize'
  | 'restore';

export interface NativeWindow {
  readonly webContents: NativeWebContents;
  setTitle(title: string): void;
  getTitle(): string;
  setSize(width: number, height: number): void;
  getBounds(): Rect;
  /** Top-left corner; a no-op on Linux (GTK4 has no client-side positioning). */
  setPosition(x: number, y: number): void;
  /** Linux applies the size only. */
  setBounds(bounds: Rect): void;
  setResizable(resizable: boolean): void;
  /** `[0, 1]`; `1` is fully opaque. */
  setOpacity(opacity: number): void;
  /** Constrains the frame size; Linux the content size. */
  setMinimumSize(width: number, height: number): void;
  /** No-op on Linux. */
  center(): void;
  show(): void;
  hide(): void;
  isVisible(): boolean;
  focus(): void;
  minimize(): void;
  maximize(): void;
  unmaximize(): void;
  isMaximized(): boolean;
  isMinimized(): boolean;
  /** Un-minimizes. */
  restore(): void;
  isFocused(): boolean;
  setFullScreen(flag: boolean): void;
  isFullScreen(): boolean;
  /** No-op on Linux (GTK4 dropped keep-above). */
  setAlwaysOnTop(flag: boolean): void;
  /**
   * A close REQUEST: consults {@link onClose}, so it can be vetoed. Idempotent. The page's
   * `window.close()` arrives here too, a tick later (Windows unverified).
   */
  close(): void;
  /** Closes without consulting {@link onClose}. */
  destroy(): void;
  /** Fires once, after teardown. */
  onClosed(callback: () => void): void;
  /** One registration per type; invoked each time the native event fires. */
  onWindowEvent(type: WindowEventType, callback: () => void): void;
  /**
   * Consulted before the title-bar button or `close()` closes the window: return `true` to
   * VETO (the window stays open), `false` to allow, after which teardown runs and `onClosed`
   * fires. Linux and Windows app quit also routes through it; macOS app quit does not.
   */
  onClose(callback: () => boolean): void;
  /**
   * Shows a realized native menu at content-relative (`x`, `y`). macOS and Windows BLOCK in a
   * nested menu-tracking loop until dismissed (D020-safe); Windows also destroys the handle.
   * Linux is non-blocking: activation arrives later via the cooperative pump.
   */
  popupMenu(menuHandle: bigint, x: number, y: number): void;
  /** Best-effort; idempotent. */
  closePopupMenu(): void;
  /** The OS window (an `NSWindow` on macOS, an `HWND` on Windows) a dialog attaches to. */
  nativeHandle?(): bigint;
  /**
   * Linux and Windows: show or hide this window's copy of the application menu bar; a bar set
   * later keeps the state. macOS has one app-wide bar and omits it.
   */
  setMenuBarVisible?(visible: boolean): void;
}

/** AppKit-only application operations; other backends omit {@link NativeApplication.appKit}. */
export interface NativeAppKit {
  setActivationPolicy(policy: 'regular' | 'accessory' | 'prohibited'): void;
  activationPolicy(): 'regular' | 'accessory' | 'prohibited';
  hide(): void;
  show(): void;
  isHidden(): boolean;
  isActive(): boolean;
  /** `''` clears it. */
  setDockBadge(label: string): void;
  getDockBadge(): string;
  /** `critical` bounces until the app is focused. */
  bounceDock(critical: boolean): void;
}

export interface NativeApplication {
  /** Starts pumping the native run loop. Idempotent. */
  start(): void;
  onReady(callback: () => void): void;
  createWindow(options: NativeWindowOptions): NativeWindow;
  /** Stops the pump once `app.quit` closed the windows; a Promise defers the exit until it settles. */
  quit(): void | Promise<void>;
  /** Electron's `activate` (a Dock-icon click). macOS only; register before {@link start}. */
  onActivate?(callback: (hasVisibleWindows: boolean) => void): void;
  /** Electron's `open-url` (a deep link). macOS only; register before {@link start}. */
  onOpenUrl?(callback: (url: string) => void): void;
  /** Electron's `open-file` (a file association). macOS only; register before {@link start}. */
  onOpenFile?(callback: (path: string) => void): void;
  /** The OS asked the app to quit (macOS Cmd+Q, Dock Quit, logout); register before {@link start}. */
  onQuitRequest?(callback: () => void): void;
  readonly appKit?: NativeAppKit;
  /** macOS and Linux. */
  showAboutPanel?(): void;
  /** Where the engine keeps the app's web data (`app.getPath('userData')`); set before {@link start}. */
  setUserDataPath?(path: string): void;
  /** Windows: the process's taskbar and notification identity (AppUserModelID). */
  setAppUserModelId?(id: string): void;
  /** The engine's own User-Agent, what a page sees with no override. */
  defaultUserAgent?(): string;
}
