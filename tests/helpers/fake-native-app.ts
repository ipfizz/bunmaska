import type {
  NativeApplication,
  NativeNavigationEvent,
  NativeWebContents,
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
  Rect,
  WindowEventType,
} from '../../src/main/platform/native';

export type FakeWindow = NativeWindow & {
  fireClosed: () => void;
  /** Fire a non-preventable window event up through the seam. */
  fireEvent: (type: WindowEventType) => void;
  /** Fire a navigation event at every listener on the window's web contents. */
  fireNavigation: (event: NativeNavigationEvent) => void;
  /** Ask the api layer about a page's window.open, as the engine would. */
  fireWindowOpen: (request: NativeWindowOpenRequest) => void;
  /**
   * Simulate a native close attempt: run the registered close callback. Returns
   * whether the close was vetoed (callback returned true). When not vetoed, the
   * fake fires `onClosed` like a real backend would.
   */
  fireCloseRequest: () => boolean;
  /** Number of times the (idempotent) teardown ran. */
  teardownCount: () => number;
  /** The User-Agent applied to this window's web contents, if any. */
  appliedUserAgent: () => string | undefined;
  /** The last opacity pushed to the native window, if any. */
  appliedOpacity: () => number | undefined;
  /** The last resizable flag pushed to the native window, if any. */
  appliedResizable: () => boolean | undefined;
  /** The last minimum size pushed to the native window, if any. */
  appliedMinSize: () => [number, number] | undefined;
  /** Whether `center` was called on the native window. */
  wasCentered: () => boolean;
  /** Every menu-bar visibility pushed to the native window (a Linux or Windows backend). */
  menuBarVisibility: boolean[];
  /** Every always-on-top flag pushed to the native window. */
  alwaysOnTop: boolean[];
};

/** A native window that records what the api layer pushes and fires what a backend would. */
export const makeFakeWindow = (options: NativeWindowOptions): FakeWindow => {
  let title = options.title;
  let visible = options.show;
  let bounds: Rect = { x: 0, y: 0, width: options.width, height: options.height };
  let maximized = false;
  let minimized = false;
  let fullscreen = false;
  let focused = false;
  let onClosed: (() => void) | undefined;
  let onClose: (() => boolean) | undefined;
  let teardowns = 0;
  let tornDown = false;
  const eventCallbacks = new Map<WindowEventType, () => void>();
  const navigationCallbacks: Array<(event: NativeNavigationEvent) => void> = [];
  let windowOpen: ((request: NativeWindowOpenRequest) => void) | undefined;
  const teardown = (): void => {
    if (tornDown) {
      return;
    }
    tornDown = true;
    teardowns += 1;
  };
  let appliedUserAgent: string | undefined;
  let appliedOpacity: number | undefined;
  let appliedResizable: boolean | undefined;
  let appliedMinSize: [number, number] | undefined;
  let centered = false;
  const menuBarVisibility: boolean[] = [];
  const alwaysOnTop: boolean[] = [];
  const webContents: NativeWebContents = {
    loadURL: () => undefined,
    loadHTML: () => undefined,
    getURL: () => 'about:blank',
    getTitle: () => '',
    reload: () => undefined,
    reloadIgnoringCache: () => undefined,
    stop: () => undefined,
    goBack: () => undefined,
    goForward: () => undefined,
    canGoBack: () => false,
    canGoForward: () => false,
    executeJavaScript: () => Promise.resolve(undefined),
    printToPDF: () => Promise.resolve(new Uint8Array(0)),
    capturePage: () => Promise.resolve(new Uint8Array(0)),
    openDevTools: () => undefined,
    closeDevTools: () => undefined,
    setZoomFactor: () => undefined,
    setUserAgent: (ua) => {
      appliedUserAgent = ua;
    },
    sendEnvelopeToRenderer: () => undefined,
    onRendererEnvelope: () => undefined,
    onNavigation: (cb) => {
      navigationCallbacks.push(cb);
    },
    onWillNavigate: () => undefined,
    onWindowOpen: (cb) => {
      windowOpen = cb;
    },
    sendInputEvent: () => undefined,
  };
  return {
    webContents,
    setTitle: (t) => {
      title = t;
    },
    getTitle: () => title,
    setSize: (w, h) => {
      bounds = { ...bounds, width: w, height: h };
    },
    setPosition: (x, y) => {
      bounds = { ...bounds, x, y };
    },
    setBounds: (b) => {
      bounds = { ...b };
    },
    getBounds: () => bounds,
    setResizable: (r) => {
      appliedResizable = r;
    },
    setOpacity: (o) => {
      appliedOpacity = o;
    },
    setMinimumSize: (w, h) => {
      appliedMinSize = [w, h];
    },
    center: () => {
      centered = true;
    },
    show: () => {
      visible = true;
      eventCallbacks.get('show')?.();
    },
    hide: () => {
      visible = false;
    },
    isVisible: () => visible,
    focus: () => {
      visible = true;
      focused = true;
    },
    minimize: () => {
      minimized = true;
    },
    maximize: () => {
      maximized = true;
    },
    unmaximize: () => {
      maximized = false;
    },
    isMaximized: () => maximized,
    isMinimized: () => minimized,
    restore: () => {
      minimized = false;
    },
    isFocused: () => focused,
    setFullScreen: (flag) => {
      fullscreen = flag;
    },
    isFullScreen: () => fullscreen,
    setAlwaysOnTop: (flag) => {
      alwaysOnTop.push(flag);
    },
    close: () => {
      // A real backend routes programmatic close through the same delegate path:
      // consult the veto, and only on a non-veto run teardown + fire closed.
      if (onClose?.() === true) {
        return;
      }
      teardown();
      onClosed?.();
    },
    destroy: () => {
      teardown();
      onClosed?.();
    },
    onClosed: (cb) => {
      onClosed = cb;
    },
    onClose: (cb) => {
      onClose = cb;
    },
    onWindowEvent: (type, cb) => {
      eventCallbacks.set(type, cb);
    },
    popupMenu: () => undefined,
    closePopupMenu: () => undefined,
    fireClosed: () => onClosed?.(),
    fireEvent: (type) => eventCallbacks.get(type)?.(),
    fireWindowOpen: (request) => windowOpen?.(request),
    fireNavigation: (event) => {
      for (const cb of navigationCallbacks) {
        cb(event);
      }
    },
    fireCloseRequest: () => {
      if (onClose?.() === true) {
        return true;
      }
      teardown();
      onClosed?.();
      return false;
    },
    setMenuBarVisible: (visible) => {
      menuBarVisibility.push(visible);
    },
    menuBarVisibility,
    alwaysOnTop,
    teardownCount: () => teardowns,
    appliedUserAgent: () => appliedUserAgent,
    appliedOpacity: () => appliedOpacity,
    appliedResizable: () => appliedResizable,
    appliedMinSize: () => appliedMinSize,
    wasCentered: () => centered,
  };
};

/** A native app whose `createWindow` builds {@link makeFakeWindow}s, recording each. */
export const makeFakeApp = (): {
  native: NativeApplication;
  created: NativeWindowOptions[];
  windows: FakeWindow[];
} => {
  const created: NativeWindowOptions[] = [];
  const windows: FakeWindow[] = [];
  const native: NativeApplication = {
    start: () => undefined,
    onReady: (cb) => cb(),
    quit: () => undefined,
    createWindow: (options) => {
      created.push(options);
      const window = makeFakeWindow(options);
      windows.push(window);
      return window;
    },
  };
  return { native, created, windows };
};
