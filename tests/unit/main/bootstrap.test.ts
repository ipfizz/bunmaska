import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { type LogRecord, resetLogger, setLogSink } from '../../../src/common/logger';
import { currentPlatform } from '../../../src/common/platform';
import { ELECTRON_COMPAT_VERSION } from '../../../src/common/version';
import { app, resetAppForTesting } from '../../../src/main/api/app';
import {
  Menu,
  resetApplicationMenuForTesting,
  setMenuRealizerForTesting,
} from '../../../src/main/api/menu';
import { resetNativeThemeObservingForTesting } from '../../../src/main/api/native-theme';
import { resetPowerMonitorObservingForTesting } from '../../../src/main/api/power-monitor';
import { setDialogBackendForTesting } from '../../../src/main/api/dialog';
import {
  applyElectronProcess,
  ensureNativeStarted,
  quitOnShutdownSignal,
  reportUncaughtException,
  reportUnhandledRejection,
  resetBootstrapForTesting,
} from '../../../src/main/bootstrap';
import { setNativeAppForTesting } from '../../../src/main/native-app';
import type { NativeApplication } from '../../../src/main/platform/native';
import { armInertObservers, inertMenuRealizer } from '../../helpers/inert-observers';
import { installSafeAppExit } from '../../helpers/safe-app-exit';
import type { DialogBackend } from '../../../src/main/platform/services';

type NativeTriggers = {
  native: NativeApplication;
  activate: (v: boolean) => void;
  openUrl: (url: string) => void;
  openFile: (path: string) => void;
  quitRequest: () => void;
};

/** A fake native app exposing triggers for its registered lifecycle callbacks. */
const makeNative = (): NativeTriggers => {
  let activateCb: ((v: boolean) => void) | undefined;
  let openUrlCb: ((url: string) => void) | undefined;
  let openFileCb: ((path: string) => void) | undefined;
  let quitRequestCb: (() => void) | undefined;
  const native: NativeApplication = {
    start: () => undefined,
    onReady: (ready) => ready(),
    createWindow: () => {
      throw new Error('createWindow not used in bootstrap tests');
    },
    quit: () => undefined,
    onActivate: (c) => {
      activateCb = c;
    },
    onOpenUrl: (c) => {
      openUrlCb = c;
    },
    onOpenFile: (c) => {
      openFileCb = c;
    },
    onQuitRequest: (c) => {
      quitRequestCb = c;
    },
  };
  return {
    native,
    activate: (v) => activateCb?.(v),
    openUrl: (url) => openUrlCb?.(url),
    openFile: (path) => openFileCb?.(path),
    quitRequest: () => quitRequestCb?.(),
  };
};

describe('bootstrap native wiring', () => {
  beforeEach(() => {
    armInertObservers();
    setMenuRealizerForTesting(inertMenuRealizer);
  });

  afterEach(() => {
    setMenuRealizerForTesting(undefined);
    resetApplicationMenuForTesting();
    setNativeAppForTesting(undefined);
    resetAppForTesting(app);
    resetBootstrapForTesting();
    resetNativeThemeObservingForTesting();
    resetPowerMonitorObservingForTesting();
  });

  test('an OS quit request runs app.quit on a later tick, never inside the native callback', async () => {
    resetAppForTesting(app);
    resetBootstrapForTesting();
    installSafeAppExit();
    const triggers = makeNative();
    setNativeAppForTesting(triggers.native);
    ensureNativeStarted();
    let beforeQuit = 0;
    const veto = (event: { preventDefault(): void }): void => {
      beforeQuit += 1;
      event.preventDefault();
    };
    app.on('before-quit', veto);
    try {
      triggers.quitRequest();
      expect(beforeQuit).toBe(0);
      for (let tick = 0; tick < 50 && beforeQuit === 0; tick += 1) {
        await Bun.sleep(2);
      }
      expect(beforeQuit).toBe(1);
    } finally {
      app.removeListener('before-quit', veto);
    }
  });

  test('forwards native activate to the app activate event with hasVisibleWindows', () => {
    installSafeAppExit();
    const { native, activate } = makeNative();
    resetBootstrapForTesting();
    setNativeAppForTesting(native);
    ensureNativeStarted();
    let seen: boolean | undefined;
    app.on('activate', (_event: unknown, hasVisibleWindows: boolean) => {
      seen = hasVisibleWindows;
    });
    activate(true);
    expect(seen).toBe(true);
  });

  test('marks the app ready once the native app signals ready', () => {
    installSafeAppExit();
    const { native } = makeNative();
    resetBootstrapForTesting();
    setNativeAppForTesting(native);
    ensureNativeStarted();
    expect(app.isReady()).toBe(true);
  });

  test.skipIf(currentPlatform() !== 'macos')(
    'installs the default application menu once the native app is ready on macOS',
    () => {
      installSafeAppExit();
      resetBootstrapForTesting();
      setNativeAppForTesting(makeNative().native);
      ensureNativeStarted();
      expect(Menu.getApplicationMenu()?.items[0]?.label).toBe(app.name);
    },
  );

  test('hands userData to a backend with its own profile before starting it', () => {
    const { native } = makeNative();
    const calls: string[] = [];
    resetBootstrapForTesting();
    setNativeAppForTesting({
      ...native,
      setUserDataPath: (path) => calls.push(`userData ${path}`),
      start: () => {
        calls.push('start');
      },
    });
    ensureNativeStarted();
    expect(calls).toEqual([`userData ${app.getPath('userData')}`, 'start']);
  });

  test('retries the native start after a failed one', () => {
    const { native } = makeNative();
    let starts = 0;
    resetBootstrapForTesting();
    setNativeAppForTesting({
      ...native,
      start: () => {
        starts += 1;
        if (starts === 1) {
          throw new Error('no display');
        }
      },
    });
    expect(() => ensureNativeStarted()).toThrow('no display');
    ensureNativeStarted();
    expect(starts).toBe(2);
  });

  test('a bare ready listener starts the native app after the current tick', async () => {
    const { native } = makeNative();
    let starts = 0;
    resetBootstrapForTesting();
    setNativeAppForTesting({ ...native, start: () => (starts += 1) });
    const listener = (): void => undefined;
    app.on('ready', listener);
    try {
      expect(starts).toBe(0);
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(starts).toBe(1);
    } finally {
      app.removeListener('ready', listener);
    }
  });

  test('forwards native open-url to the app open-url event', () => {
    installSafeAppExit();
    const { native, openUrl } = makeNative();
    resetBootstrapForTesting();
    setNativeAppForTesting(native);
    ensureNativeStarted();
    let seen: string | undefined;
    app.on('open-url', (_event: unknown, url: string) => {
      seen = url;
    });
    openUrl('myapp://deep/link');
    expect(seen).toBe('myapp://deep/link');
  });

  test('forwards native open-file to the app open-file event', () => {
    installSafeAppExit();
    const { native, openFile } = makeNative();
    resetBootstrapForTesting();
    setNativeAppForTesting(native);
    ensureNativeStarted();
    let seen: string | undefined;
    app.on('open-file', (_event: unknown, path: string) => {
      seen = path;
    });
    openFile('/Users/ada/doc.txt');
    expect(seen).toBe('/Users/ada/doc.txt');
  });
});

describe('bootstrap quit wiring', () => {
  afterEach(() => {
    setNativeAppForTesting(undefined);
    resetAppForTesting(app);
    resetBootstrapForTesting();
  });

  const withCountingNative = (): { quits: () => number } => {
    let quits = 0;
    const { native } = makeNative();
    setNativeAppForTesting({
      ...native,
      quit: () => {
        quits += 1;
      },
    });
    installSafeAppExit();
    ensureNativeStarted();
    return { quits: () => quits };
  };

  test('a will-quit veto leaves the native run loop running', () => {
    const counting = withCountingNative();
    const veto = (event: { preventDefault(): void }): void => {
      event.preventDefault();
    };
    app.on('will-quit', veto);
    try {
      app.quit();
      expect(counting.quits()).toBe(0);
    } finally {
      app.removeListener('will-quit', veto);
    }
  });

  test('a completed quit stops the native run loop once', () => {
    const counting = withCountingNative();
    app.quit();
    expect(counting.quits()).toBe(1);
  });
});

describe("Electron's default uncaughtException handler", () => {
  const shown: { message: string; detail: string }[] = [];
  beforeEach(() => {
    armInertObservers();
    setMenuRealizerForTesting(inertMenuRealizer);
    shown.length = 0;
    const fake: DialogBackend = {
      showMessageBox: (spec) => {
        shown.push({ message: spec.message, detail: spec.detail });
        return { response: 0, checkboxChecked: false };
      },
      showOpenDialog: () => [],
      showSaveDialog: () => '',
      showMessageBoxSync: () => 0,
      showOpenDialogSync: () => [],
      showSaveDialogSync: () => '',
    };
    setDialogBackendForTesting(fake);
  });
  afterEach(() => {
    setDialogBackendForTesting(undefined);
    setMenuRealizerForTesting(undefined);
    resetApplicationMenuForTesting();
    setNativeAppForTesting(undefined);
    resetBootstrapForTesting();
  });

  test('is installed when the native app starts', () => {
    setNativeAppForTesting(makeNative().native);
    ensureNativeStarted();
    expect(process.listeners('uncaughtException')).toContain(reportUncaughtException);
  });

  test('shows the error in a box when the app has no handler of its own', () => {
    const error = new Error('listener bug');
    reportUncaughtException(error);
    expect(shown).toEqual([
      {
        message: 'A JavaScript error occurred in the main process',
        detail: `Uncaught Exception:\n${error.stack}`,
      },
    ]);
  });

  test("leaves the error to the app's own handler", () => {
    const own = (): void => undefined;
    process.on('uncaughtException', own);
    try {
      reportUncaughtException(new Error('handled elsewhere'));
    } finally {
      process.off('uncaughtException', own);
    }
    expect(shown).toEqual([]);
  });
});

describe("Electron's default unhandledRejection report", () => {
  afterEach(() => {
    setMenuRealizerForTesting(undefined);
    resetApplicationMenuForTesting();
    setNativeAppForTesting(undefined);
    resetBootstrapForTesting();
    resetLogger();
  });

  test('is installed when the native app starts, so a stray rejection is not fatal', () => {
    armInertObservers();
    setMenuRealizerForTesting(inertMenuRealizer);
    setNativeAppForTesting(makeNative().native);
    ensureNativeStarted();
    expect(process.listeners('unhandledRejection')).toContain(reportUnhandledRejection);
    resetBootstrapForTesting();
    expect(process.listeners('unhandledRejection')).not.toContain(reportUnhandledRejection);
  });

  test("logs the reason like Electron's warning when the app has no handler", () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    reportUnhandledRejection(new Error('lost promise'));
    expect(records.map((record) => record.level)).toEqual(['error']);
    expect(records[0]?.message).toContain('Unhandled promise rejection');
  });

  test("leaves the rejection to the app's own handler", () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    const own = (): void => undefined;
    process.on('unhandledRejection', own);
    try {
      reportUnhandledRejection(new Error('handled elsewhere'));
    } finally {
      process.off('unhandledRejection', own);
    }
    expect(records).toEqual([]);
  });
});

describe.skipIf(currentPlatform() === 'windows')("Electron's graceful shutdown signals", () => {
  afterEach(() => {
    setMenuRealizerForTesting(undefined);
    resetApplicationMenuForTesting();
    setNativeAppForTesting(undefined);
    resetBootstrapForTesting();
    resetAppForTesting(app);
  });

  test('the first SIGTERM, SIGINT or SIGHUP quits the app gracefully, the next one kills', () => {
    armInertObservers();
    setMenuRealizerForTesting(inertMenuRealizer);
    setNativeAppForTesting(makeNative().native);
    ensureNativeStarted();
    const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
    expect(signals.map((s) => process.listeners(s).includes(quitOnShutdownSignal))).toEqual([
      true,
      true,
      true,
    ]);
    let beforeQuit = 0;
    app.once('before-quit', (event: { preventDefault(): void }) => {
      beforeQuit += 1;
      event.preventDefault();
    });
    quitOnShutdownSignal();
    expect(beforeQuit).toBe(1);
    // With the handlers gone, a second signal gets the default action: the process ends.
    expect(signals.map((s) => process.listeners(s).includes(quitOnShutdownSignal))).toEqual([
      false,
      false,
      false,
    ]);
  });
});

describe("Electron's main-process globals", () => {
  type Proc = Parameters<typeof applyElectronProcess>[0];
  const proc = (argv: string[], execPath: string): Proc => ({
    argv,
    execPath,
    versions: { bun: '1.4.2' },
  });

  test('gives a dev run the browser type, the Electron version, resourcesPath and defaultApp', () => {
    const p = proc(
      ['/opt/homebrew/bin/bun', '/proj/src/main.ts', '--flag'],
      '/opt/homebrew/bin/bun',
    );
    applyElectronProcess(p, '/proj', false);
    expect(p).toMatchObject({
      argv: ['/opt/homebrew/bin/bun', '/proj/src/main.ts', '--flag'],
      execPath: '/opt/homebrew/bin/bun',
      versions: { bun: '1.4.2', electron: ELECTRON_COMPAT_VERSION },
      type: 'browser',
      resourcesPath: '/proj',
      defaultApp: true,
      getSystemVersion: expect.any(Function),
    });
  });

  test("gives a packaged app Electron's [exe, ...args] argv and no defaultApp", () => {
    const exe = '/Applications/Demo.app/Contents/MacOS/Demo';
    const p = proc(['bun', '/$bunfs/root/Demo', 'notes.txt'], exe);
    applyElectronProcess(p, '/Applications/Demo.app/Contents/MacOS', true);
    expect(p.argv).toEqual([exe, 'notes.txt']);
    expect(p.defaultApp).toBeUndefined();
    expect(p.resourcesPath).toBe('/Applications/Demo.app/Contents/MacOS');
  });

  test('are set on the real process as soon as bunmaska loads', () => {
    expect((process as { type?: string }).type).toBe('browser');
    expect(process.versions['electron']).toBe(ELECTRON_COMPAT_VERSION);
  });
});
