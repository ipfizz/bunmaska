import { CString, type Pointer } from 'bun:ffi';
import { isDevRestart } from '../../dev-reload';
import { FFIError, UnsupportedPlatformError } from '../../../common/errors';
import { createLogger } from '../../../common/logger';
import { CooperativePump } from '../../run-loop';
import { cstr } from '../cstr';
import type { NativeMenuItemSpec } from '../services';
import type {
  NativeApplication,
  NativeNavigationEvent,
  NativeProtocol,
  NativeWebContents,
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
  Rect,
  WindowEventType,
} from '../native';
import {
  AppNavigations,
  askWindowOpen,
  Listeners,
  ReadyLatch,
  RendererBridge,
} from '../seam-state';
import { injectedScripts } from '../web-scripts';
import { runExec } from '../../ipc/exec-wrapper';
import { CommittedUri } from './committed-uri';
import { linuxPrintToPDF } from './linux-print-to-pdf';
import { loadGObjectFFI } from './gobject-ffi';
import { loadGtkFFI } from './gtk-ffi';
import {
  ACTION_GROUP_PREFIX,
  type CurrentAppMenu,
  getCurrentAppMenu,
  onAppMenuChanged,
  realizeForWindow,
  rewireForWindow,
} from './gtk-menu';
import { loadGtkMenuFFI } from './gtk-menu-ffi';
import { createLinuxDrain } from './gtk-run-loop';
import {
  makeCloseRequestCallback,
  makeCreateCallback,
  makeLoadCallbacks,
  makeNoContextMenuCallback,
  makeNotifyCallback,
  makeWebViewCloseCallback,
  SignalRegistry,
} from './gtk-signals';
import {
  callAsyncInPageWorld,
  createWebViewWithIpc,
  evaluateInPageWorld,
  sendToRenderer,
} from './webkit-ipc';
import { capturePage as webkitCapturePage } from './webkit-snapshot';
import { registerAllSchemes } from './webkit-uri-scheme';
import { loadWebKitGtkFFI, readGetUriResult } from './webkitgtk-ffi';

// Never GtkApplication or g_main_loop_run: both block Bun's only thread (D020).

const log = createLogger('linux-backend');

const GTK_TRUE = 1;
const GTK_FALSE = 0;
/** `GtkOrientation`: stack the menu bar above the webview vertically. */
const GTK_ORIENTATION_VERTICAL = 1;

class LinuxWebContents implements NativeWebContents {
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
  constructor(
    userPreloadSource?: string,
    frame?: boolean,
    protocol?: NativeProtocol,
    relatedView?: Pointer,
  ) {
    const wired = createWebViewWithIpc({
      scripts: injectedScripts({
        preloadScript: userPreloadSource,
        frame,
        domReadyWorld: 'isolated',
      }),
      onMessage: (json: string) => {
        this.#bridge.markReady();
        this.#envelopeListeners.emit(json);
      },
      onDomReady: () => this.#dispatchNavigation({ type: 'dom-ready' }),
      ...(relatedView === undefined ? {} : { relatedView }),
    });
    this.#view = wired.view;
    this.#ucm = wired.ucm;
    this.#registry = wired.registry;
    registerAllSchemes(this.#view, protocol);
    const webkit = loadWebKitGtkFFI();
    const settings = webkit.symbols.webkit_web_view_get_settings(this.#view);
    // Developer extras stay off until openDevTools: they put Inspect Element in the page's menu.
    // Electron's default file:// privileges; universal access (CORS for http too) stays off.
    webkit.symbols.webkit_settings_set_allow_file_access_from_file_urls(settings, GTK_TRUE);
    this.#registry.connect(this.#view, 'context-menu', makeNoContextMenuCallback());
    const load = makeLoadCallbacks((event) => this.#dispatchNavigation(event));
    this.#registry.connect(this.#view, 'load-changed', load.changed);
    this.#registry.connect(this.#view, 'load-failed', load.failed);
    this.#registry.connect(
      this.#view,
      'create',
      makeCreateCallback(
        (url) =>
          askWindowOpen(this.#windowOpenCallback, { url }, (options) => {
            const window = new LinuxWindow(options, this.#view);
            return { window, view: window.view() };
          }) ?? null,
      ),
    );
    this.#registry.connect(
      this.#view,
      'close',
      makeWebViewCloseCallback(() => this.#closeRequests.emit()),
    );
    this.#registry.connect(
      this.#view,
      'notify::title',
      makeNotifyCallback(() =>
        this.#dispatchNavigation({ type: 'page-title-updated', title: this.getTitle() }),
      ),
    );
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
    return webkit === undefined ? '' : readGetUriResult(webkit.webkit_web_view_get_uri(this.#view));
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
      : readGetUriResult(webkit.webkit_web_view_get_title(this.#view));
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

/** Title, visibility and minimized state are tracked in JS: GTK 4 has no reliable getters for them. */
class LinuxWindow implements NativeWindow {
  readonly #window: Pointer;
  readonly #box: Pointer;
  #menuBar: Pointer | null = null;
  #menuBarVisible = true;
  readonly #webContents: LinuxWebContents;
  readonly #registry = new SignalRegistry();
  #title: string;
  #visible = false;
  #minimized = false;
  #active = false;
  #maximized = false;
  #defaultWidth: number;
  #defaultHeight: number;
  #closed = false;
  #activePopover: Pointer | null = null;
  readonly #closedCallbacks: Array<() => void> = [];
  #onClose: (() => boolean) | undefined;
  #releaseAppMenu: (() => void) | undefined;
  readonly #eventHandlers = new Map<WindowEventType, () => void>();

  #emitEvent(type: WindowEventType): void {
    this.#eventHandlers.get(type)?.();
  }

  /** `relatedView` is the opener of a window.open popup. */
  constructor(options: NativeWindowOptions, relatedView?: Pointer) {
    const gtk = loadGtkFFI();
    this.#title = options.title;
    this.#defaultWidth = options.width;
    this.#defaultHeight = options.height;
    const window = gtk.symbols.gtk_window_new();
    if (window === null) {
      throw new FFIError('gtk_window_new() returned NULL');
    }
    this.#window = window;
    gtk.symbols.gtk_window_set_title(this.#window, cstr(options.title));
    gtk.symbols.gtk_window_set_default_size(this.#window, options.width, options.height);
    if (options.frame === false) {
      gtk.symbols.gtk_window_set_decorated(this.#window, GTK_FALSE);
    }
    if (options.resizable === false) {
      gtk.symbols.gtk_window_set_resizable(this.#window, GTK_FALSE);
    }
    if (options.fullscreen === true) {
      gtk.symbols.gtk_window_fullscreen(this.#window);
    }

    this.#webContents = new LinuxWebContents(
      options.preloadScript,
      options.frame,
      options.protocol,
      relatedView,
    );
    // Always a box, so a later setApplicationMenu can prepend a bar without reparenting the view.
    const menu = loadGtkMenuFFI().symbols;
    const box = menu.gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    if (box === null) {
      throw new FFIError('gtk_box_new() returned NULL');
    }
    this.#box = box;
    // A vertical box gives a non-expanding child its natural height, which is 0 for a webview.
    menu.gtk_widget_set_vexpand(this.#webContents.view(), 1);
    menu.gtk_box_append(box, this.#webContents.view());
    gtk.symbols.gtk_window_set_child(this.#window, box);
    this.#setAppMenu(getCurrentAppMenu());
    this.#releaseAppMenu = onAppMenuChanged((appMenu) => this.#setAppMenu(appMenu));

    this.#registry.connect(
      this.#window,
      'close-request',
      makeCloseRequestCallback(() => this.#requestClose()),
    );
    // A request like the title bar's, a tick later: never destroy the view inside its own signal.
    this.#webContents.onCloseRequest(() => setTimeout(() => this.close(), 0));

    this.#registry.connect(
      this.#window,
      'notify::is-active',
      makeNotifyCallback(() => {
        const active = gtk.symbols.gtk_window_is_active(this.#window) !== 0;
        if (active === this.#active) {
          return;
        }
        this.#active = active;
        this.#emitEvent(active ? 'focus' : 'blur');
      }),
    );

    // GTK 4 leaves default-width/height untouched while maximized or fullscreen.
    this.#registry.connect(
      this.#window,
      'notify::maximized',
      makeNotifyCallback(() => {
        const maximized = gtk.symbols.gtk_window_is_maximized(this.#window) !== 0;
        if (maximized === this.#maximized) {
          return;
        }
        this.#maximized = maximized;
        this.#emitEvent('resize');
        this.#emitEvent(maximized ? 'maximize' : 'unmaximize');
      }),
    );
    this.#registry.connect(
      this.#window,
      'notify::fullscreened',
      makeNotifyCallback(() => this.#emitEvent('resize')),
    );

    // One thunk per signal, so the registry closes each exactly once.
    this.#registry.connect(
      this.#window,
      'notify::default-width',
      makeNotifyCallback(() => this.#emitEvent('resize')),
    );
    this.#registry.connect(
      this.#window,
      'notify::default-height',
      makeNotifyCallback(() => this.#emitEvent('resize')),
    );

    if (options.show) {
      this.show();
    }
  }

  get webContents(): NativeWebContents {
    return this.#webContents;
  }

  /** @internal The `WebKitWebView*` this window hosts. */
  view(): Pointer {
    return this.#webContents.view();
  }

  /** Swap this window's bar for `appMenu`'s, realized per window so role items act here (D039). */
  #setAppMenu(appMenu: CurrentAppMenu | undefined): void {
    if (this.#closed) {
      return;
    }
    const menu = loadGtkMenuFFI().symbols;
    if (this.#menuBar !== null) {
      menu.gtk_box_remove(this.#box, this.#menuBar);
      this.#menuBar = null;
    }
    if (appMenu === undefined) {
      return;
    }
    // ponytail: a replaced bar's realization stays retained; release it once the bar is finalized.
    const entry = realizeForWindow(appMenu.specs, (spec) => this.#dispatchRole(spec));
    const bar = menu.gtk_popover_menu_bar_new_from_model(Number(entry.model) as unknown as Pointer);
    if (bar === null) {
      return;
    }
    menu.gtk_box_prepend(this.#box, bar);
    this.#menuBar = bar;
    if (!this.#menuBarVisible) {
      loadGtkFFI().symbols.gtk_widget_set_visible(bar, GTK_FALSE);
    }
    menu.gtk_widget_insert_action_group(
      this.#window,
      cstr(ACTION_GROUP_PREFIX),
      Number(entry.group) as unknown as Pointer,
    );
  }

  setMenuBarVisible(visible: boolean): void {
    this.#menuBarVisible = visible;
    if (this.#menuBar !== null) {
      this.#gtk()?.gtk_widget_set_visible(this.#menuBar, visible ? GTK_TRUE : GTK_FALSE);
    }
  }

  /** Run a menu role on this window and its view (D039). */
  #dispatchRole(spec: NativeMenuItemSpec): void {
    const gtk = this.#gtk(); // undefined once closed: the view and window may be freed.
    if (gtk === undefined) {
      return;
    }
    const win = this.#window;
    if (spec.editingCommand !== undefined) {
      loadWebKitGtkFFI().symbols.webkit_web_view_execute_editing_command(
        this.#webContents.view(),
        cstr(spec.editingCommand),
      );
    } else if (spec.windowAction === 'minimize') {
      gtk.gtk_window_minimize(win);
    } else if (spec.windowAction === 'close') {
      this.close();
    } else if (spec.windowAction === 'zoom') {
      if (gtk.gtk_window_is_maximized(win) !== 0) {
        gtk.gtk_window_unmaximize(win);
      } else {
        gtk.gtk_window_maximize(win);
      }
    } else if (spec.windowAction === 'togglefullscreen') {
      if (gtk.gtk_window_is_fullscreen(win) !== 0) {
        gtk.gtk_window_unfullscreen(win);
      } else {
        gtk.gtk_window_fullscreen(win);
      }
    } // ponytail: appAction roles (quit/about) are inert on a Linux click; their shortcuts work (D039)
  }

  /** Native close: true vetoes; otherwise tear down and let GTK destroy the window. */
  #requestClose(): boolean {
    if (this.#closed) {
      return false;
    }
    if (this.#vetoed()) {
      return true;
    }
    this.#handleClosed();
    return false;
  }

  /** A throwing `close` listener does not veto: the window still closes, as in Electron. */
  #vetoed(): boolean {
    try {
      return this.#onClose?.() === true;
    } catch (error) {
      log.error("a 'close' listener threw; closing anyway", error);
      return false;
    }
  }

  #handleClosed(): void {
    if (this.#closed) {
      return;
    }
    this.#closed = true;
    this.#visible = false;
    this.#closeActivePopover(); // drop any open context-menu popover before teardown.
    for (const callback of this.#closedCallbacks) {
      try {
        callback();
      } catch (error) {
        log.error("a 'closed' listener threw", error);
      }
    }
    this.#releaseAppMenu?.();
    this.#webContents.teardown();
    this.#registry.disconnectAll();
  }

  /** GTK symbols while the window lives; `undefined` once it is destroyed (freed). */
  #gtk(): ReturnType<typeof loadGtkFFI>['symbols'] | undefined {
    return this.#closed ? undefined : loadGtkFFI().symbols;
  }

  setTitle(title: string): void {
    this.#title = title;
    this.#gtk()?.gtk_window_set_title(this.#window, cstr(title));
  }

  getTitle(): string {
    return this.#title;
  }

  setSize(width: number, height: number): void {
    this.#defaultWidth = width;
    this.#defaultHeight = height;
    this.#gtk()?.gtk_window_set_default_size(this.#window, width, height);
  }

  setPosition(_x: number, _y: number): void {
    // No-op: GTK 4 has no client positioning; the compositor places windows (Wayland forbids it).
  }

  setBounds(bounds: Rect): void {
    this.setSize(bounds.width, bounds.height);
  }

  setResizable(resizable: boolean): void {
    this.#gtk()?.gtk_window_set_resizable(this.#window, resizable ? GTK_TRUE : GTK_FALSE);
  }

  setOpacity(opacity: number): void {
    this.#gtk()?.gtk_widget_set_opacity(this.#window, opacity);
  }

  setMinimumSize(width: number, height: number): void {
    this.#gtk()?.gtk_widget_set_size_request(this.#window, width, height);
  }

  center(): void {
    // No-op: see setPosition.
  }

  getBounds(): Rect {
    const gtk = this.#gtk();
    const width = gtk?.gtk_widget_get_width(this.#window) ?? 0;
    const height = gtk?.gtk_widget_get_height(this.#window) ?? 0;
    return {
      x: 0,
      y: 0,
      width: width > 0 ? width : this.#defaultWidth,
      height: height > 0 ? height : this.#defaultHeight,
    };
  }

  show(): void {
    const gtk = this.#gtk();
    if (gtk === undefined) {
      return;
    }
    gtk.gtk_widget_set_visible(this.#window, GTK_TRUE);
    // `present` requests focus; a dev respawn leaves the editor focused.
    if (!isDevRestart()) {
      gtk.gtk_window_present(this.#window);
    }
    this.#visible = true;
    this.#minimized = false;
    this.#emitEvent('show');
  }

  hide(): void {
    const gtk = this.#gtk();
    if (gtk === undefined) {
      return;
    }
    gtk.gtk_widget_set_visible(this.#window, GTK_FALSE);
    this.#visible = false;
    this.#emitEvent('hide');
  }

  isVisible(): boolean {
    return this.#visible;
  }

  focus(): void {
    this.#gtk()?.gtk_window_present(this.#window);
  }

  minimize(): void {
    this.#gtk()?.gtk_window_minimize(this.#window);
    this.#minimized = true;
  }

  maximize(): void {
    this.#gtk()?.gtk_window_maximize(this.#window);
  }

  unmaximize(): void {
    this.#gtk()?.gtk_window_unmaximize(this.#window);
  }

  isMaximized(): boolean {
    return (this.#gtk()?.gtk_window_is_maximized(this.#window) ?? 0) !== 0;
  }

  isMinimized(): boolean {
    return this.#minimized; // ponytail: misses WM iconify and never emits minimize/restore; X11 reports it via GdkToplevel notify::state
  }

  restore(): void {
    this.#gtk()?.gtk_window_unminimize(this.#window);
    this.#minimized = false;
  }

  isFocused(): boolean {
    return (this.#gtk()?.gtk_window_is_active(this.#window) ?? 0) !== 0;
  }

  setFullScreen(flag: boolean): void {
    const gtk = this.#gtk();
    if (flag) {
      gtk?.gtk_window_fullscreen(this.#window);
    } else {
      gtk?.gtk_window_unfullscreen(this.#window);
    }
  }

  isFullScreen(): boolean {
    return (this.#gtk()?.gtk_window_is_fullscreen(this.#window) ?? 0) !== 0;
  }

  setAlwaysOnTop(_flag: boolean): void {
    // No-op: GTK 4 dropped keep-above and has no portable replacement.
  }

  close(): void {
    if (this.#closed || this.#vetoed()) {
      return;
    }
    this.destroy(); // no-op when a `close` listener already destroyed the window
  }

  destroy(): void {
    if (this.#closed) {
      return;
    }
    this.#handleClosed();
    loadGtkFFI().symbols.gtk_window_destroy(this.#window);
  }

  onClosed(callback: () => void): void {
    this.#closedCallbacks.push(callback);
  }

  onClose(callback: () => boolean): void {
    this.#onClose = callback;
  }

  onWindowEvent(type: WindowEventType, callback: () => void): void {
    this.#eventHandlers.set(type, callback);
  }

  popupMenu(menuHandle: bigint, x: number, y: number): void {
    if (this.#closed) {
      return;
    }
    // ponytail: each popup's wired realization stays retained; release it once its popover is finalized.
    const entry = rewireForWindow(menuHandle, (spec) => this.#dispatchRole(spec));
    if (entry === undefined) {
      return; // unknown handle
    }
    const menu = loadGtkMenuFFI();
    this.#closeActivePopover(); // replace any open popover.
    const popover = menu.symbols.gtk_popover_menu_new_from_model(
      Number(entry.model) as unknown as Pointer,
    );
    if (popover === null) {
      return;
    }
    menu.symbols.gtk_widget_set_parent(popover, this.#window);
    // Without its action group the items render but stay inert.
    menu.symbols.gtk_widget_insert_action_group(
      popover,
      cstr(ACTION_GROUP_PREFIX),
      Number(entry.group) as unknown as Pointer,
    );
    // A 1x1 GdkRectangle { x, y, width, height } is a point, window-relative.
    menu.symbols.gtk_popover_set_pointing_to(popover, new Int32Array([x, y, 1, 1]));
    menu.symbols.gtk_popover_popup(popover); // non-blocking; item activation fires via the pump.
    this.#activePopover = popover;
  }

  closePopupMenu(): void {
    this.#closeActivePopover();
  }

  #closeActivePopover(): void {
    if (this.#activePopover === null) {
      return;
    }
    const menu = loadGtkMenuFFI();
    menu.symbols.gtk_popover_popdown(this.#activePopover);
    menu.symbols.gtk_widget_unparent(this.#activePopover);
    this.#activePopover = null;
  }
}

export class LinuxApplication implements NativeApplication {
  #pump: CooperativePump | undefined;
  #started = false;
  readonly #ready = new ReadyLatch();

  start(): void {
    if (this.#started) {
      return;
    }
    const gtk = loadGtkFFI();
    if (gtk.symbols.gtk_init_check() === 0) {
      throw new FFIError('gtk_init_check() failed: no display available for the Linux backend');
    }
    this.#started = true;
    // Pump first: a throwing 'ready' listener must not leave GTK unpumped.
    this.#pump = new CooperativePump(createLinuxDrain());
    this.#pump.start();
    this.#ready.markReady();
  }

  onReady(callback: () => void): void {
    this.#ready.onReady(callback);
  }

  showAboutPanel(): void {
    const gtk = loadGtkFFI();
    const dialog = gtk.symbols.gtk_about_dialog_new(); // ponytail: no name, version or parent; needs gtk_about_dialog_set_* in gtk-ffi
    if (dialog !== null) {
      gtk.symbols.gtk_window_present(dialog);
    }
  }

  /** A fresh WebKitSettings carries the engine's default User-Agent. */
  defaultUserAgent(): string {
    const webkit = loadWebKitGtkFFI().symbols;
    const settings = webkit.webkit_settings_new();
    if (settings === null) {
      return '';
    }
    try {
      const userAgent = webkit.webkit_settings_get_user_agent(settings);
      return userAgent === null ? '' : new CString(userAgent).toString();
    } finally {
      loadGObjectFFI().symbols.g_object_unref(settings);
    }
  }

  createWindow(options: NativeWindowOptions): NativeWindow {
    return new LinuxWindow(options);
  }

  quit(): void {
    if (!this.#started) {
      return;
    }
    this.#pump?.stop();
    this.#pump = undefined;
    this.#started = false;
  }
}

export const createLinuxApplication = (): NativeApplication => new LinuxApplication();
