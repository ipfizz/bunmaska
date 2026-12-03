import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InvalidArgumentError } from '../../../../src/common/errors';
import { resetLogger, setLogSink } from '../../../../src/common/logger';
import { app, resetAppForTesting, setAppEnvironmentForTesting } from '../../../../src/main/api/app';
import {
  Menu,
  realizeMenu,
  resetApplicationMenuForTesting,
  setMenuRealizerForTesting,
} from '../../../../src/main/api/menu';
import {
  BrowserWindow,
  resetWindowRegistryForTesting,
} from '../../../../src/main/api/browser-window';
import { protocol } from '../../../../src/main/api/protocol';
import { resetSessionForTesting, session } from '../../../../src/main/api/session';
import { resetWebContentsIdsForTesting, WebContents } from '../../../../src/main/api/web-contents';
import { webContents } from '../../../../src/main/api/web-contents-module';
import { resetBootstrapForTesting } from '../../../../src/main/bootstrap';
import { resetInertWarningsForTesting } from '../../../../src/main/member-shims';
import { setNativeAppForTesting } from '../../../../src/main/native-app';
import type {
  NativeApplication,
  NativeNavigationEvent,
  NativeWebContents,
  NativeWindow,
  NativeWindowOptions,
  Rect,
  WindowEventType,
} from '../../../../src/main/platform/native';
import { appEnvironmentAt } from '../../../helpers/app-env';
import { armInertObservers, inertMenuRealizer } from '../../../helpers/inert-observers';
import { appExitCodes, installSafeAppExit } from '../../../helpers/safe-app-exit';
import type { NativeMenuItemSpec } from '../../../../src/main/platform/services';

type FakeWindow = NativeWindow & {
  fireClosed: () => void;
  /** Fire a non-preventable window event up through the seam. */
  fireEvent: (type: WindowEventType) => void;
  /** Fire a navigation event at every listener on the window's web contents. */
  fireNavigation: (event: NativeNavigationEvent) => void;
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

const makeFakeWindow = (options: NativeWindowOptions): FakeWindow => {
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
    setWindowOpenHandler: () => undefined,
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

const makeFakeApp = (): {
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

let created: NativeWindowOptions[];
let windows: FakeWindow[];
let fakeApp: ReturnType<typeof makeFakeApp>;

beforeEach(() => {
  armInertObservers();
  setMenuRealizerForTesting(inertMenuRealizer);
  resetWindowRegistryForTesting();
  resetWebContentsIdsForTesting();
  resetBootstrapForTesting();
  installSafeAppExit();
  fakeApp = makeFakeApp();
  created = fakeApp.created;
  windows = fakeApp.windows;
  setNativeAppForTesting(fakeApp.native);
});

afterEach(() => {
  setNativeAppForTesting(undefined);
  setMenuRealizerForTesting(undefined);
  resetApplicationMenuForTesting();
  resetAppForTesting(app);
  resetSessionForTesting(session.defaultSession);
});

describe('BrowserWindow default-session user agent', () => {
  test('applies the default session user agent to a new window', () => {
    session.defaultSession.setUserAgent('Bunmaska/UA (test)');
    new BrowserWindow();
    expect(windows[0]?.appliedUserAgent()).toBe('Bunmaska/UA (test)');
  });

  test('does not override the user agent when the session has none', () => {
    new BrowserWindow();
    expect(windows[0]?.appliedUserAgent()).toBeUndefined();
  });

  test("never pins the engine's own user agent, which the session reports by default", () => {
    setNativeAppForTesting({ ...fakeApp.native, defaultUserAgent: () => 'Engine/1.0' });
    const win = new BrowserWindow();
    expect(windows[0]?.appliedUserAgent()).toBeUndefined();
    expect(win.webContents.getUserAgent()).toBe('Engine/1.0');
  });

  test('applies app.userAgentFallback when the session has no override', () => {
    app.userAgentFallback = 'Fallback/1.0';
    new BrowserWindow();
    expect(windows[0]?.appliedUserAgent()).toBe('Fallback/1.0');
  });

  test('a session user agent takes precedence over app.userAgentFallback', () => {
    app.userAgentFallback = 'Fallback/1.0';
    session.defaultSession.setUserAgent('Session/2.0');
    new BrowserWindow();
    expect(windows[0]?.appliedUserAgent()).toBe('Session/2.0');
  });
});

describe('BrowserWindow runtime setters', () => {
  test('setResizable toggles the native window and isResizable cache', () => {
    const win = new BrowserWindow();
    expect(win.isResizable()).toBe(true);
    win.setResizable(false);
    expect(windows[0]?.appliedResizable()).toBe(false);
    expect(win.isResizable()).toBe(false);
  });

  test('isResizable reflects the constructor option', () => {
    expect(new BrowserWindow({ resizable: false }).isResizable()).toBe(false);
  });

  test('setOpacity clamps to [0,1], pushes native, and getOpacity tracks it', () => {
    const win = new BrowserWindow();
    expect(win.getOpacity()).toBe(1);
    win.setOpacity(0.5);
    expect(windows[0]?.appliedOpacity()).toBe(0.5);
    expect(win.getOpacity()).toBe(0.5);
    win.setOpacity(2);
    expect(win.getOpacity()).toBe(1);
    win.setOpacity(-1);
    expect(win.getOpacity()).toBe(0);
  });

  test('setMinimumSize pushes native and getMinimumSize tracks it', () => {
    const win = new BrowserWindow();
    expect(win.getMinimumSize()).toEqual([0, 0]);
    win.setMinimumSize(400, 300);
    expect(windows[0]?.appliedMinSize()).toEqual([400, 300]);
    expect(win.getMinimumSize()).toEqual([400, 300]);
  });

  test('getSize derives from the native bounds', () => {
    const win = new BrowserWindow({ width: 1024, height: 768 });
    expect(win.getSize()).toEqual([1024, 768]);
    win.setSize(640, 480);
    expect(win.getSize()).toEqual([640, 480]);
  });

  test('center delegates to the native window', () => {
    const win = new BrowserWindow();
    win.center();
    expect(windows[0]?.wasCentered()).toBe(true);
  });
});

describe('BrowserWindow.loadURL', () => {
  test("returns the web contents' load promise", async () => {
    const win = new BrowserWindow();
    const loaded = win.loadURL('https://app.test/');
    for (const type of ['did-start-loading', 'did-finish-load', 'did-stop-loading'] as const) {
      windows[0]?.fireNavigation({ type });
    }
    await loaded;
    expect(win.webContents.isLoading()).toBe(false);
  });
});

describe('BrowserWindow construction', () => {
  test("Electron's placement options apply through the window's own setters", () => {
    const win = new BrowserWindow({
      x: 40,
      y: 60,
      minWidth: 320,
      minHeight: 240,
      alwaysOnTop: true,
      opacity: 0.5,
    });
    expect(win.getPosition()).toEqual([40, 60]);
    expect(win.getMinimumSize()).toEqual([320, 240]);
    expect(windows[0]?.alwaysOnTop).toEqual([true]);
    expect(win.getOpacity()).toBe(0.5);
  });

  test('center applies only without an explicit position, which needs both x and y', () => {
    new BrowserWindow({ center: true, x: 10 });
    new BrowserWindow({ center: true, x: 10, y: 20 });
    expect(windows[0]?.wasCentered()).toBe(true);
    expect(windows[1]?.wasCentered()).toBe(false);
  });

  test('a named partition throws instead of sharing the one session, before a window opens', () => {
    expect(() => new BrowserWindow({ webPreferences: { partition: 'persist:account' } })).toThrow(
      "'webPreferences.partition' is not supported",
    );
    expect(created).toEqual([]);
    expect(() => new BrowserWindow({ webPreferences: { partition: '' } })).not.toThrow();
  });

  test("applies Electron's defaults when no options are given, titled with the app's name", () => {
    app.setName('Notes');
    const win = new BrowserWindow();
    expect(created[0]).toEqual({ width: 800, height: 600, title: 'Notes', show: false });
    expect(win.isVisible()).toBe(true);
  });

  test('passes through provided options', () => {
    const win = new BrowserWindow({ width: 1024, height: 768, title: 'My App', show: false });
    expect(created[0]).toEqual({ width: 1024, height: 768, title: 'My App', show: false });
    expect(win.isVisible()).toBe(false);
  });

  test('the initial show is emitted after the window is wired and announced', () => {
    let shown = 0;
    app.on('browser-window-created', (_event: unknown, win: BrowserWindow) => {
      win.on('show', () => {
        shown += 1;
      });
    });
    new BrowserWindow();
    expect(shown).toBe(1);
  });

  test('forwards resizable, frame, and fullscreen when provided', () => {
    new BrowserWindow({ resizable: false, frame: false, fullscreen: true });
    expect(created[0]).toMatchObject({ resizable: false, frame: false, fullscreen: true });
  });

  test('hands the registered protocol schemes and their dispatcher to the backend', () => {
    protocol.handle('bmtest', () => ({ data: 'hi', mimeType: 'text/plain' }));
    try {
      new BrowserWindow();
      const served = created[0]?.protocol;
      expect(served?.schemes).toEqual(['bmtest']);
      expect(served?.dispatch('bmtest://x')?.mimeType).toBe('text/plain');
    } finally {
      protocol.unhandle('bmtest');
    }
  });

  test('omits resizable/frame/fullscreen when not provided', () => {
    new BrowserWindow();
    expect(created[0]).not.toHaveProperty('resizable');
    expect(created[0]).not.toHaveProperty('frame');
    expect(created[0]).not.toHaveProperty('fullscreen');
  });

  test('assigns incrementing ids', () => {
    const a = new BrowserWindow();
    const b = new BrowserWindow();
    expect(b.id).toBe(a.id + 1);
  });

  test('exposes a WebContents instance', () => {
    const win = new BrowserWindow();
    expect(win.webContents).toBeDefined();
    expect(typeof win.webContents.loadURL).toBe('function');
  });

  test('is a Node EventEmitter', () => {
    expect(typeof new BrowserWindow().on).toBe('function');
  });

  test('leaves preloadScript undefined when webPreferences is omitted', () => {
    new BrowserWindow();
    expect(created[0]?.preloadScript).toBeUndefined();
  });
});

describe('BrowserWindow webPreferences Bunmaska replaces', () => {
  const warningsFor = (webPreferences: Record<string, unknown>): string[] => {
    const warnings: string[] = [];
    setLogSink((record) => {
      if (record.level === 'warn') {
        warnings.push(record.message);
      }
    });
    try {
      new BrowserWindow({ webPreferences });
    } finally {
      resetLogger();
    }
    return warnings;
  };

  test('nodeIntegration: true warns that pages get no Node, pointing at contextBridge', () => {
    const warnings = warningsFor({ nodeIntegration: true });
    expect(warnings).toEqual([expect.stringContaining('nodeIntegration')]);
    expect(warnings[0]).toContain('contextBridge');
  });

  test.skipIf(process.platform === 'win32')(
    'contextIsolation: false warns that the preload stays isolated',
    () => {
      expect(warningsFor({ contextIsolation: false })).toEqual([
        expect.stringContaining('contextIsolation'),
      ]);
    },
  );

  test("Electron's secure defaults pass without a word", () => {
    expect(warningsFor({ nodeIntegration: false, contextIsolation: true })).toEqual([]);
  });
});

describe('BrowserWindow webPreferences.preload', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-preload-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  /** What the injected preload leaves on its world's global when it runs. */
  const runInjected = (script: string | undefined): Record<string, unknown> => {
    const scope: Record<string, unknown> = {};
    new Function('globalThis', script ?? '')(scope);
    return scope;
  };

  test('bundles the preload file and passes it as preloadScript', () => {
    const preloadPath = join(dir, 'preload.js');
    writeFileSync(preloadPath, 'globalThis.ran = process.type;\n');

    new BrowserWindow({ webPreferences: { preload: preloadPath } });

    expect(runInjected(created[0]?.preloadScript)['ran']).toBe('renderer');
  });

  test('resolves a relative preload path against app.getAppPath(), not the working directory', () => {
    writeFileSync(join(dir, 'relative-preload.js'), 'globalThis.ran = true;\n');
    setAppEnvironmentForTesting(app, appEnvironmentAt(dir));

    new BrowserWindow({ webPreferences: { preload: 'relative-preload.js' } });

    expect(runInjected(created[0]?.preloadScript)['ran']).toBe(true);
  });

  test('throws InvalidArgumentError naming the path when the preload is missing', () => {
    const missing = join(dir, 'does-not-exist.js');
    expect(() => new BrowserWindow({ webPreferences: { preload: missing } })).toThrow(
      InvalidArgumentError,
    );
    expect(() => new BrowserWindow({ webPreferences: { preload: missing } })).toThrow(missing);
  });
});

describe('BrowserWindow registry', () => {
  test('getAllWindows returns open windows in creation order', () => {
    const a = new BrowserWindow();
    const b = new BrowserWindow();
    expect(BrowserWindow.getAllWindows().map((w) => w.id)).toEqual([a.id, b.id]);
  });

  test('fromId returns the matching window', () => {
    const a = new BrowserWindow();
    expect(BrowserWindow.fromId(a.id)).toBe(a);
  });

  test('fromId returns undefined for an unknown id', () => {
    expect(BrowserWindow.fromId(9999)).toBeUndefined();
  });

  test('fromWebContents returns the owning open window, else null', () => {
    const a = new BrowserWindow();
    const b = new BrowserWindow();
    expect(BrowserWindow.fromWebContents(b.webContents)).toBe(b);
    a.close();
    expect(BrowserWindow.fromWebContents(a.webContents)).toBeNull();
  });

  test('getFocusedWindow returns the focused window, else null', () => {
    new BrowserWindow();
    const b = new BrowserWindow();
    expect(BrowserWindow.getFocusedWindow()).toBeNull();
    b.focus();
    expect(BrowserWindow.getFocusedWindow()).toBe(b);
  });

  test('a menu item click receives the focused window', () => {
    let specs: readonly NativeMenuItemSpec[] = [];
    setMenuRealizerForTesting({
      realize: (items) => {
        specs = items;
        return 1n;
      },
      setApplicationMenu: () => undefined,
    });
    try {
      new BrowserWindow();
      const b = new BrowserWindow();
      b.focus();
      let received: unknown;
      realizeMenu(
        Menu.buildFromTemplate([{ label: 'Go', click: (_item, window) => (received = window) }]),
      );
      specs[0]?.onClick?.();
      expect(received).toBe(b);
    } finally {
      setMenuRealizerForTesting(undefined);
    }
  });
});

describe('the webContents module', () => {
  test('getAllWebContents lists the open windows in creation order, without closed ones', () => {
    const a = new BrowserWindow();
    const b = new BrowserWindow();
    const c = new BrowserWindow();
    b.close();
    expect(webContents.getAllWebContents()).toEqual([a.webContents, c.webContents]);
  });

  test('fromId finds an open web contents by its own id, not its window id', () => {
    new WebContents(makeFakeWindow({ width: 1, height: 1, title: '', show: false }).webContents);
    const b = new BrowserWindow();
    expect(b.webContents.id).not.toBe(b.id);
    expect(webContents.fromId(b.webContents.id)).toBe(b.webContents);
    b.close();
    expect(webContents.fromId(b.webContents.id)).toBeUndefined();
  });

  test("getFocusedWebContents is the focused window's, else null", () => {
    new BrowserWindow();
    const b = new BrowserWindow();
    expect(webContents.getFocusedWebContents()).toBeNull();
    b.focus();
    expect(webContents.getFocusedWebContents()).toBe(b.webContents);
  });
});

describe('BrowserWindow lifecycle', () => {
  test('title getter reflects setter', () => {
    const win = new BrowserWindow({ title: 'initial' });
    win.setTitle('updated');
    expect(win.getTitle()).toBe('updated');
  });

  test('setSize updates bounds', () => {
    const win = new BrowserWindow();
    win.setSize(300, 200);
    expect(win.getBounds()).toEqual({ x: 0, y: 0, width: 300, height: 200 });
  });

  test('setPosition moves the window and getPosition reads it back', () => {
    const win = new BrowserWindow();
    win.setPosition(120, 80);
    expect(win.getPosition()).toEqual([120, 80]);
    expect(win.getBounds()).toMatchObject({ x: 120, y: 80 });
  });

  test('setBounds sets position and size together', () => {
    const win = new BrowserWindow();
    win.setBounds({ x: 50, y: 60, width: 800, height: 600 });
    expect(win.getBounds()).toEqual({ x: 50, y: 60, width: 800, height: 600 });
    expect(win.getPosition()).toEqual([50, 60]);
    expect(win.getSize()).toEqual([800, 600]);
  });

  test('close emits closed, removes from registry, and marks destroyed', () => {
    const win = new BrowserWindow();
    let closedEvents = 0;
    win.on('closed', () => {
      closedEvents += 1;
    });
    win.close();
    expect(closedEvents).toBe(1);
    expect(win.isDestroyed()).toBe(true);
    expect(BrowserWindow.fromId(win.id)).toBeUndefined();
  });
});

describe('BrowserWindow lifecycle events', () => {
  const simpleEvents: WindowEventType[] = [
    'focus',
    'blur',
    'show',
    'hide',
    'resize',
    'maximize',
    'unmaximize',
    'minimize',
    'restore',
  ];

  for (const type of simpleEvents) {
    test(`re-emits the native '${type}' event`, () => {
      const win = new BrowserWindow();
      let fired = 0;
      win.on(type, () => {
        fired += 1;
      });
      windows[0]?.fireEvent(type);
      expect(fired).toBe(1);
    });
  }

  test('ready-to-show fires once, as the first document is ready, not at its full load', () => {
    const win = new BrowserWindow();
    const order: string[] = [];
    win.on('ready-to-show', () => order.push('ready-to-show'));
    win.webContents.on('dom-ready', () => order.push('dom-ready'));
    win.webContents.on('did-finish-load', () => order.push('did-finish-load'));
    windows[0]?.fireNavigation({ type: 'did-start-loading' });
    windows[0]?.fireNavigation({ type: 'dom-ready' });
    windows[0]?.fireNavigation({ type: 'did-finish-load' });
    windows[0]?.fireNavigation({ type: 'dom-ready' });
    expect(order).toEqual(['ready-to-show', 'dom-ready', 'did-finish-load', 'dom-ready']);
  });

  test('a page that reports no dom-ready is ready to show at its load', () => {
    const win = new BrowserWindow();
    let shown = 0;
    win.on('ready-to-show', () => {
      shown += 1;
    });
    windows[0]?.fireNavigation({ type: 'did-finish-load' });
    expect(shown).toBe(1);
  });

  test('a failed first load still shows the window; an aborted one waits for the next', () => {
    const win = new BrowserWindow();
    let shown = 0;
    win.on('ready-to-show', () => {
      shown += 1;
    });
    const fail = (errorCode: number) =>
      windows[0]?.fireNavigation({
        type: 'did-fail-load',
        errorCode,
        errorDescription: '',
        url: '',
      });
    fail(-3);
    expect(shown).toBe(0);
    fail(-102);
    expect(shown).toBe(1);
  });

  test('a native close request with no listeners proceeds to closed', () => {
    const win = new BrowserWindow();
    let closed = 0;
    win.on('closed', () => {
      closed += 1;
    });
    const vetoed = windows[0]?.fireCloseRequest();
    expect(vetoed).toBe(false);
    expect(closed).toBe(1);
    expect(win.isDestroyed()).toBe(true);
  });

  test("emits a preventable 'close' before 'closed' with an Electron-style event", () => {
    const win = new BrowserWindow();
    const order: string[] = [];
    let eventArg: { preventDefault: () => void; defaultPrevented: boolean } | undefined;
    win.on('close', (event) => {
      order.push('close');
      eventArg = event;
    });
    win.on('closed', () => order.push('closed'));
    windows[0]?.fireCloseRequest();
    expect(order).toEqual(['close', 'closed']);
    expect(typeof eventArg?.preventDefault).toBe('function');
    expect(eventArg?.defaultPrevented).toBe(false);
  });

  test("a 'close' listener calling preventDefault vetoes the close", () => {
    const win = new BrowserWindow();
    let closed = 0;
    win.on('close', (event) => {
      event.preventDefault();
    });
    win.on('closed', () => {
      closed += 1;
    });
    const vetoed = windows[0]?.fireCloseRequest();
    expect(vetoed).toBe(true);
    expect(closed).toBe(0);
    expect(win.isDestroyed()).toBe(false);
    expect(BrowserWindow.fromId(win.id)).toBe(win);
  });

  test('a non-prevented close after a prevented one still closes', () => {
    const win = new BrowserWindow();
    let prevent = true;
    win.on('close', (event) => {
      if (prevent) {
        event.preventDefault();
      }
    });
    expect(windows[0]?.fireCloseRequest()).toBe(true);
    expect(win.isDestroyed()).toBe(false);
    prevent = false;
    expect(windows[0]?.fireCloseRequest()).toBe(false);
    expect(win.isDestroyed()).toBe(true);
  });

  test('programmatic close() consults close listeners (preventable)', () => {
    const win = new BrowserWindow();
    win.on('close', (event) => {
      event.preventDefault();
    });
    win.close();
    expect(win.isDestroyed()).toBe(false);
  });

  test('teardown runs exactly once across repeated native close requests', () => {
    new BrowserWindow();
    windows[0]?.fireCloseRequest();
    windows[0]?.fireCloseRequest();
    expect(windows[0]?.teardownCount()).toBe(1);
  });
});

describe('BrowserWindow page title', () => {
  const retitle = (title: string): void => {
    windows[0]?.fireNavigation({ type: 'page-title-updated', title });
  };

  test("the window takes the page's title, after its page-title-updated", () => {
    const win = new BrowserWindow({ title: 'Initial' });
    const seen: unknown[] = [];
    win.on('page-title-updated', (_event: unknown, title: string, explicitSet: boolean) => {
      seen.push([title, explicitSet, win.getTitle()]);
    });
    retitle('Inbox (3)');
    expect(seen).toEqual([['Inbox (3)', true, 'Initial']]);
    expect(win.getTitle()).toBe('Inbox (3)');
  });

  test("preventDefault keeps the window's own title", () => {
    const win = new BrowserWindow({ title: 'Mine' });
    win.on('page-title-updated', (event: { preventDefault(): void }) => event.preventDefault());
    retitle('Theirs');
    expect(win.getTitle()).toBe('Mine');
  });

  test('a page without a title leaves the window title as it was', () => {
    const win = new BrowserWindow({ title: 'Mine' });
    let fired = 0;
    win.on('page-title-updated', () => {
      fired += 1;
    });
    retitle('');
    expect([fired, win.getTitle()]).toEqual([0, 'Mine']);
  });
});

describe('BrowserWindow menu bar', () => {
  test('removeMenu and setMenu(null) hide the Linux or Windows menu bar for good', () => {
    const win = new BrowserWindow();
    win.removeMenu();
    expect(windows[0]?.menuBarVisibility).toEqual([false]);
    win.setMenuBarVisibility(true);
    expect(win.isMenuBarVisible()).toBe(false);
    new BrowserWindow().setMenu(null);
    expect(windows[1]?.menuBarVisibility).toEqual([false]);
  });

  test('setMenuBarVisibility hides and shows the bar, and isMenuBarVisible follows', () => {
    const win = new BrowserWindow();
    win.setMenuBarVisibility(false);
    expect(win.isMenuBarVisible()).toBe(false);
    win.setMenuBarVisibility(true);
    expect(win.isMenuBarVisible()).toBe(true);
    expect(windows[0]?.menuBarVisibility).toEqual([false, true]);
  });

  test('autoHideMenuBar starts the bar hidden until setAutoHideMenuBar(false)', () => {
    const win = new BrowserWindow({ autoHideMenuBar: true });
    expect(windows[0]?.menuBarVisibility).toEqual([false]);
    expect(win.isMenuBarAutoHide()).toBe(true);
    win.setAutoHideMenuBar(false);
    expect(win.isMenuBarVisible()).toBe(true);
    expect(windows[0]?.menuBarVisibility).toEqual([false, true]);
  });

  test('setMenu with a menu shows the application menu instead, warning once', () => {
    const records: string[] = [];
    setLogSink((record) => records.push(record.message));
    try {
      const win = new BrowserWindow();
      win.removeMenu();
      win.setMenu(Menu.buildFromTemplate([{ label: 'File' }]));
      win.setMenu(Menu.buildFromTemplate([{ label: 'Edit' }]));
      expect(win.isMenuBarVisible()).toBe(true);
      expect(records.filter((m) => m.startsWith('BrowserWindow.setMenu()'))).toHaveLength(1);
    } finally {
      resetLogger();
      resetInertWarningsForTesting();
    }
  });

  test('without a per-window bar (macOS) the calls change nothing native and warn nothing', () => {
    const records: string[] = [];
    setLogSink((record) => records.push(record.message));
    try {
      const win = new BrowserWindow();
      const native = windows[0] as Partial<FakeWindow>;
      delete native.setMenuBarVisible;
      win.setMenu(Menu.buildFromTemplate([{ label: 'File' }]));
      win.removeMenu();
      win.setMenuBarVisibility(false);
      expect(windows[0]?.menuBarVisibility).toEqual([]);
      expect(records).toEqual([]);
    } finally {
      resetLogger();
    }
  });
});

describe('BrowserWindow after closed', () => {
  test('methods throw Electron TypeError without reaching the native window', () => {
    const win = new BrowserWindow({ title: 'before' });
    win.close();
    expect(() => win.setTitle('after')).toThrow(new TypeError('Object has been destroyed'));
    expect(() => win.close()).toThrow(TypeError);
    expect(windows[0]?.getTitle()).toBe('before');
    expect(windows[0]?.teardownCount()).toBe(1);
  });

  test('isDestroyed keeps answering', () => {
    const win = new BrowserWindow();
    win.destroy();
    expect(win.isDestroyed()).toBe(true);
    expect(win.webContents.isDestroyed()).toBe(true);
  });

  test('native window events after closed are not re-emitted', () => {
    const win = new BrowserWindow();
    let moved = 0;
    win.on('move', () => {
      moved += 1;
    });
    win.close();
    windows[0]?.fireEvent('move');
    expect(moved).toBe(0);
  });
});

describe('App-level window events', () => {
  test('constructing a window emits browser-window-created with the window', () => {
    let received: BrowserWindow | undefined;
    app.on('browser-window-created', (_event: unknown, win: BrowserWindow) => {
      received = win;
    });
    const win = new BrowserWindow();
    expect(received).toBe(win);
  });

  test('constructing a window emits web-contents-created with the web contents', () => {
    let received: unknown;
    app.on('web-contents-created', (_event: unknown, contents: unknown) => {
      received = contents;
    });
    const win = new BrowserWindow();
    expect(received).toBe(win.webContents);
  });

  test('native focus re-emits app browser-window-focus with the window', () => {
    const win = new BrowserWindow();
    let focused: BrowserWindow | undefined;
    app.on('browser-window-focus', (_event: unknown, w: BrowserWindow) => {
      focused = w;
    });
    windows[0]?.fireEvent('focus');
    expect(focused).toBe(win);
  });

  test('native blur re-emits app browser-window-blur with the window', () => {
    const win = new BrowserWindow();
    let blurred: BrowserWindow | undefined;
    app.on('browser-window-blur', (_event: unknown, w: BrowserWindow) => {
      blurred = w;
    });
    windows[0]?.fireEvent('blur');
    expect(blurred).toBe(win);
  });

  test('closing the last window emits app window-all-closed', () => {
    const win = new BrowserWindow();
    let fired = 0;
    app.on('window-all-closed', () => {
      fired += 1;
    });
    win.close();
    expect(fired).toBe(1);
  });

  test('window-all-closed fires only once the final window closes', () => {
    const a = new BrowserWindow();
    const b = new BrowserWindow();
    let fired = 0;
    app.on('window-all-closed', () => {
      fired += 1;
    });
    a.close();
    expect(fired).toBe(0);
    b.close();
    expect(fired).toBe(1);
  });

  test('closing the last window with no listener quits the app', () => {
    const win = new BrowserWindow();
    win.close();
    expect(appExitCodes()).toEqual([0]);
  });

  test("closing emits the web contents' destroyed right after closed", () => {
    const win = new BrowserWindow();
    const order: string[] = [];
    win.on('closed', () => order.push('closed'));
    win.webContents.on('destroyed', () => order.push(`destroyed ${win.webContents.isDestroyed()}`));
    win.close();
    expect(order).toEqual(['closed', 'destroyed true']);
  });

  test('a throwing destroyed listener still lets the last close quit the app', () => {
    const win = new BrowserWindow();
    win.webContents.on('destroyed', () => {
      throw new Error('listener bug');
    });
    expect(() => win.close()).toThrow('listener bug');
    expect(appExitCodes()).toEqual([0]);
  });

  test('a throwing closed listener still lets the last close quit the app', () => {
    const win = new BrowserWindow();
    win.on('closed', () => {
      throw new Error('listener bug');
    });
    expect(() => win.close()).toThrow('listener bug');
    expect(appExitCodes()).toEqual([0]);
  });

  test('app.quit closes every window, then exits', () => {
    const a = new BrowserWindow();
    const b = new BrowserWindow();
    const closed: string[] = [];
    a.on('closed', () => closed.push('a'));
    b.on('closed', () => closed.push('b'));
    app.quit();
    expect(closed).toEqual(['a', 'b']);
    expect(appExitCodes()).toEqual([0]);
  });

  test("app.quit finishes when one window's closed listener closes another", () => {
    const main = new BrowserWindow();
    const prefs = new BrowserWindow();
    main.on('closed', () => prefs.close());
    app.quit();
    expect(prefs.isDestroyed()).toBe(true);
    expect(appExitCodes()).toEqual([0]);
  });

  test('app.exit destroys every window without asking: closed fires, close does not', () => {
    const win = new BrowserWindow();
    const events: string[] = [];
    win.on('close', (event: { preventDefault(): void }) => {
      events.push('close');
      event.preventDefault();
    });
    win.on('closed', () => events.push('closed'));
    app.exit(4);
    expect(events).toEqual(['closed']);
    expect(appExitCodes()).toEqual([4]);
  });

  test('a close veto during app.quit keeps the window and cancels the quit', () => {
    const dirty = new BrowserWindow();
    dirty.on('close', (event: { preventDefault(): void }) => event.preventDefault());
    app.quit();
    expect(dirty.isDestroyed()).toBe(false);
    expect(appExitCodes()).toEqual([]);
  });

  test('app.quit emits no window-all-closed while it closes the windows', () => {
    new BrowserWindow();
    let fired = 0;
    app.on('window-all-closed', () => {
      fired += 1;
    });
    app.quit();
    expect(fired).toBe(0);
    expect(appExitCodes()).toEqual([0]);
  });

  test('a window-all-closed listener suppresses the default quit', () => {
    const win = new BrowserWindow();
    app.on('window-all-closed', () => undefined);
    win.close();
    expect(appExitCodes()).toEqual([]);
  });
});

describe('BrowserWindow window controls', () => {
  test('restore clears the minimized state', () => {
    const win = new BrowserWindow();
    win.minimize();
    expect(win.isMinimized()).toBe(true);
    win.restore();
    expect(win.isMinimized()).toBe(false);
  });

  test('isFocused reflects the native state', () => {
    const win = new BrowserWindow();
    expect(win.isFocused()).toBe(false);
    win.focus();
    expect(win.isFocused()).toBe(true);
  });

  test('setFullScreen toggles isFullScreen', () => {
    const win = new BrowserWindow();
    expect(win.isFullScreen()).toBe(false);
    win.setFullScreen(true);
    expect(win.isFullScreen()).toBe(true);
    win.setFullScreen(false);
    expect(win.isFullScreen()).toBe(false);
  });

  test('setAlwaysOnTop does not throw', () => {
    const win = new BrowserWindow();
    expect(() => win.setAlwaysOnTop(true)).not.toThrow();
  });

  test('destroy force-closes even when a close listener vetoes', () => {
    const win = new BrowserWindow();
    win.on('close', (event) => event.preventDefault());
    win.destroy();
    expect(win.isDestroyed()).toBe(true);
    expect(BrowserWindow.fromId(win.id)).toBeUndefined();
  });
});
