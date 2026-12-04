import { afterEach, describe, expect, test } from 'bun:test';
import { App, setAppEnvironmentForTesting } from '../../../../src/main/api/app';
import { setDialogBackendForTesting } from '../../../../src/main/api/dialog';
import type { MessageBoxSpec } from '../../../../src/main/platform/services';
import { setAppSingleInstanceForTesting } from '../../../../src/main/api/app-instance-lock';
import {
  markAppReady,
  setAppErrorReporter,
  setAppShutdownHook,
  setAppStartHook,
  setAppWindowCloser,
} from '../../../../src/main/api/app-lifecycle';
import { setNativeAppForTesting } from '../../../../src/main/native-app';
import type { NativeAppKit, NativeApplication } from '../../../../src/main/platform/native';
import {
  type AppEnvironment,
  buildAppEnvironment,
  type EnvironmentDeps,
} from '../../../../src/main/api/app-environment';
import {
  encodePayload,
  type LockBackend,
  SingleInstanceManager,
} from '../../../../src/main/api/single-instance';
import {
  Menu,
  resetApplicationMenuForTesting,
  setMenuRealizerForTesting,
} from '../../../../src/main/api/menu';
import type { AppPathName } from '../../../../src/main/api/app-paths';
import { InvalidArgumentError } from '../../../../src/common/errors';
import { settled } from '../../../helpers/settled';

/** Normalize host separators to POSIX so path comparisons match on any host. */
const slash = (s: string): string => s.replaceAll('\\', '/');

const fakeEnv = (overrides: Partial<EnvironmentDeps> = {}): AppEnvironment =>
  buildAppEnvironment({
    platform: 'macos',
    home: '/Users/ada',
    temp: '/tmp',
    execPath: '/opt/homebrew/bin/bun',
    mainScript: '/proj/src/main.ts',
    cwd: '/proj',
    env: {},
    locale: 'en-US',
    readFile: (path) =>
      slash(path) === '/proj/package.json'
        ? JSON.stringify({ productName: 'Demo App', name: 'demo', version: '4.2.0' })
        : undefined,
    exit: () => undefined,
    relaunch: () => undefined,
    ...overrides,
  });

/** A fresh App with an injected fake environment. */
const appWith = (overrides: Partial<EnvironmentDeps> = {}): App => {
  const a = new App();
  setAppEnvironmentForTesting(a, fakeEnv(overrides));
  return a;
};

describe('App.isReady', () => {
  test('is false on a fresh instance', () => {
    expect(new App().isReady()).toBe(false);
  });

  test('is true after markReady', () => {
    const a = new App();
    markAppReady(a);
    expect(a.isReady()).toBe(true);
  });
});

describe('App.markReady', () => {
  test('emits ready exactly once when called multiple times', async () => {
    const a = new App();
    let calls = 0;
    a.on('ready', () => {
      calls += 1;
    });
    markAppReady(a);
    markAppReady(a);
    markAppReady(a);
    await Promise.resolve();
    expect(calls).toBe(1);
  });

  test('emits ready after markReady returns, not inside it', async () => {
    const a = new App();
    const order: string[] = [];
    a.on('ready', () => order.push('ready'));
    markAppReady(a);
    order.push('returned');
    await Promise.resolve();
    expect(order).toEqual(['returned', 'ready']);
  });

  test('fires a handler registered in the same tick as markReady', async () => {
    const a = new App();
    markAppReady(a);
    let fired = false;
    a.on('ready', () => {
      fired = true;
    });
    await Promise.resolve();
    expect(fired).toBe(true);
  });

  test('does not fire handlers registered after ready was emitted', async () => {
    const a = new App();
    markAppReady(a);
    await Promise.resolve();
    let fired = false;
    a.on('ready', () => {
      fired = true;
    });
    await Promise.resolve();
    expect(fired).toBe(false);
  });
});

describe('App.whenReady', () => {
  test('resolves immediately when already ready', async () => {
    const a = new App();
    markAppReady(a);
    await a.whenReady();
  });

  test('resolves after markReady when called before', async () => {
    const a = new App();
    const promise = a.whenReady();
    markAppReady(a);
    await promise;
  });

  test('starts the app once, after the code later in the same tick', async () => {
    const a = new App();
    const names: string[] = [];
    setAppStartHook(a, () => {
      names.push(a.getName());
      markAppReady(a);
    });
    const ready = Promise.all([a.whenReady(), a.whenReady()]);
    a.setName('Later This Tick');
    expect(names).toEqual([]);
    await ready;
    expect(names).toEqual(['Later This Tick']);
  });

  test('many early callers share one ready listener', () => {
    const a = new App();
    setAppStartHook(a, () => undefined);
    for (let i = 0; i < 20; i += 1) {
      void a.whenReady();
    }
    expect(a.listenerCount('ready')).toBe(0);
  });

  test('a start hook that marks ready resolves whenReady', async () => {
    const a = new App();
    setAppStartHook(a, () => markAppReady(a));
    await a.whenReady();
    expect(a.isReady()).toBe(true);
  });

  test('rejects instead of throwing when the start hook fails', async () => {
    const a = new App();
    setAppStartHook(a, () => {
      throw new Error('no display');
    });
    expect(await settled(a.whenReady())).toThrow('no display');
  });
});

describe('App.quit', () => {
  /** An app whose env records exit codes instead of killing the process. */
  const quittableApp = (): { app: App; exits: number[] } => {
    const exits: number[] = [];
    const a = new App();
    setAppEnvironmentForTesting(
      a,
      fakeEnv({
        exit: (code) => {
          exits.push(code);
        },
      }),
    );
    return { app: a, exits };
  };

  test('closes the windows after before-quit and before will-quit', () => {
    const { app: a, exits } = quittableApp();
    const order: string[] = [];
    a.on('before-quit', () => order.push('before-quit'));
    setAppWindowCloser(a, () => {
      order.push('close windows');
      return true;
    });
    a.on('will-quit', () => order.push('will-quit'));
    a.quit();
    expect(order).toEqual(['before-quit', 'close windows', 'will-quit']);
    expect(exits).toEqual([0]);
  });

  test('a window that refuses to close cancels the quit, and a later quit still runs', () => {
    const { app: a, exits } = quittableApp();
    let windowsLeft = true;
    setAppWindowCloser(a, () => !windowsLeft);
    let willQuit = 0;
    a.on('will-quit', () => {
      willQuit += 1;
    });
    a.quit();
    expect(willQuit).toBe(0);
    expect(exits).toEqual([]);
    windowsLeft = false;
    a.quit();
    expect(exits).toEqual([0]);
  });

  test('a throwing quit listener is reported and the quit still finishes', () => {
    const { app: a, exits } = quittableApp();
    const reported: unknown[] = [];
    setAppErrorReporter(a, (error) => reported.push(error));
    const heard: string[] = [];
    for (const name of ['before-quit', 'will-quit', 'quit']) {
      a.on(name, () => {
        throw new Error(`${name} bug`);
      });
      a.on(name, () => heard.push(name));
    }
    a.quit();
    expect(heard).toEqual(['before-quit', 'will-quit', 'quit']);
    expect(reported.map((error) => (error as Error).message)).toEqual([
      'before-quit bug',
      'will-quit bug',
      'quit bug',
    ]);
    expect(exits).toEqual([0]);
  });

  test('a throwing shutdown hook is reported and the app still exits', () => {
    const { app: a, exits } = quittableApp();
    const reported: unknown[] = [];
    setAppErrorReporter(a, (error) => reported.push(error));
    setAppShutdownHook(a, () => {
      throw new Error('engine gone');
    });
    a.quit(2);
    expect(reported).toHaveLength(1);
    expect(exits).toEqual([2]);
  });

  test('quit listeners receive an event and the exit code', () => {
    const { app: a } = quittableApp();
    const seen: unknown[] = [];
    a.on('quit', (event: unknown, code: unknown) => {
      seen.push(typeof (event as { preventDefault?: unknown }).preventDefault, code);
    });
    a.quit(4);
    expect(seen).toEqual(['function', 4]);
  });

  test('exits only after an asynchronous shutdown hook settles', async () => {
    const { app: a, exits } = quittableApp();
    let finish: () => void = () => undefined;
    setAppShutdownHook(
      a,
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    a.quit(3);
    expect(exits).toEqual([]);
    finish();
    await Bun.sleep(0);
    expect(exits).toEqual([3]);
  });

  test('exits even when the shutdown hook rejects', async () => {
    const { app: a, exits } = quittableApp();
    setAppShutdownHook(a, () => Promise.reject(new Error('engine wedged')));
    a.quit();
    await Bun.sleep(0);
    expect(exits).toEqual([0]);
  });

  test('emits before-quit, will-quit, then quit in order, then exits', () => {
    const { app: a, exits } = quittableApp();
    const order: string[] = [];
    a.on('before-quit', () => order.push('before-quit'));
    a.on('will-quit', () => order.push('will-quit'));
    a.on('quit', () => order.push('quit'));
    a.quit();
    expect(order).toEqual(['before-quit', 'will-quit', 'quit']);
    expect(exits).toEqual([0]);
  });

  test('before-quit preventDefault aborts the quit', () => {
    const { app: a, exits } = quittableApp();
    let willQuitFired = false;
    a.on('before-quit', (event: { preventDefault(): void }) => event.preventDefault());
    a.on('will-quit', () => {
      willQuitFired = true;
    });
    a.quit();
    expect(willQuitFired).toBe(false);
    expect(exits).toEqual([]);
  });

  test('will-quit preventDefault aborts the quit before quit/exit', () => {
    const { app: a, exits } = quittableApp();
    let quitFired = false;
    a.on('will-quit', (event: { preventDefault(): void }) => event.preventDefault());
    a.on('quit', () => {
      quitFired = true;
    });
    a.quit();
    expect(quitFired).toBe(false);
    expect(exits).toEqual([]);
  });

  test('emits quit with the exit code and exits with it', () => {
    const { app: a, exits } = quittableApp();
    let quitCode = -1;
    a.on('quit', (_event: unknown, code: number) => {
      quitCode = code;
    });
    a.quit(5);
    expect(quitCode).toBe(5);
    expect(exits).toEqual([5]);
  });

  test('a prevented quit can be retried', () => {
    const { app: a, exits } = quittableApp();
    let prevent = true;
    a.on('before-quit', (event: { preventDefault(): void }) => {
      if (prevent) {
        event.preventDefault();
      }
    });
    a.quit();
    expect(exits).toEqual([]);
    prevent = false;
    a.quit();
    expect(exits).toEqual([0]);
  });
});

describe('App name & version', () => {
  test('getName prefers productName from the manifest', () => {
    expect(appWith().getName()).toBe('Demo App');
  });

  test('setName overrides getName and the name accessor mirrors it', () => {
    const a = appWith();
    a.setName('Renamed');
    expect(a.getName()).toBe('Renamed');
    expect(a.name).toBe('Renamed');
    a.name = 'Again';
    expect(a.getName()).toBe('Again');
  });

  test('getVersion returns the manifest version', () => {
    expect(appWith().getVersion()).toBe('4.2.0');
  });

  test("userAgentFallback defaults to the engine's user agent and is settable", () => {
    setNativeAppForTesting({
      start: () => undefined,
      onReady: () => undefined,
      quit: () => undefined,
      createWindow: () => {
        throw new Error('createWindow unused');
      },
      defaultUserAgent: () => 'Engine/1.0',
    });
    try {
      const a = appWith();
      expect(a.userAgentFallback).toBe('Engine/1.0');
      a.userAgentFallback = 'MyApp/1.0';
      expect(a.userAgentFallback).toBe('MyApp/1.0');
    } finally {
      setNativeAppForTesting(undefined);
    }
  });
});

describe('app.showAboutPanel', () => {
  test("shows the name and version in a message box where the OS has no about panel, as Electron's Windows does", async () => {
    const boxes: MessageBoxSpec[] = [];
    setNativeAppForTesting({
      start: () => undefined,
      onReady: () => undefined,
      quit: () => undefined,
      createWindow: () => {
        throw new Error('createWindow unused');
      },
    });
    setDialogBackendForTesting({
      showMessageBox: async (spec) => {
        boxes.push(spec);
        return { response: 0, checkboxChecked: false };
      },
      showOpenDialog: () => [],
      showSaveDialog: () => '',
      showMessageBoxSync: () => 0,
      showOpenDialogSync: () => [],
      showSaveDialogSync: () => '',
    });
    try {
      appWith().showAboutPanel();
      await Bun.sleep(0);
    } finally {
      setDialogBackendForTesting(undefined);
      setNativeAppForTesting(undefined);
    }
    expect(boxes).toHaveLength(1);
    expect(boxes[0]?.message).toContain('4.2.0');
  });
});

describe('App paths', () => {
  test('getAppPath returns the resolved app root', () => {
    expect(slash(appWith().getAppPath())).toBe('/proj');
  });

  test('getPath(userData) is appData/<name> using the resolved name', () => {
    expect(appWith().getPath('userData')).toBe('/Users/ada/Library/Application Support/Demo App');
  });

  test('getPath reflects a setName override in userData', () => {
    const a = appWith();
    a.setName('Renamed');
    expect(a.getPath('userData')).toBe('/Users/ada/Library/Application Support/Renamed');
  });

  test('setPath overrides a specific path', () => {
    const a = appWith();
    a.setPath('userData', '/custom/data');
    expect(a.getPath('userData')).toBe('/custom/data');
  });

  test('setPath rejects a name getPath does not know', () => {
    expect(() => appWith().setPath('bogus' as AppPathName, '/x')).toThrow(InvalidArgumentError);
  });

  test('setPath rejects a relative path', () => {
    expect(() => appWith().setPath('userData', 'data')).toThrow(InvalidArgumentError);
  });

  test('Linux user folders come from xdg-user-dirs', () => {
    const userDirs =
      '# written by xdg-user-dirs-update\nXDG_DOWNLOAD_DIR="$HOME/Téléchargements"\n';
    const a = appWith({
      platform: 'linux',
      home: '/home/ada',
      readFile: (path) =>
        slash(path) === '/home/ada/.config/user-dirs.dirs' ? userDirs : undefined,
    });
    expect(a.getPath('downloads')).toBe('/home/ada/Téléchargements');
  });

  test('setAppLogsPath without a path restores the platform default', () => {
    const a = appWith();
    a.setAppLogsPath('/var/log/custom');
    a.setAppLogsPath();
    expect(a.getPath('logs')).toBe('/Users/ada/Library/Logs/Demo App');
  });
});

describe('App locale', () => {
  test('getLocale returns the normalized locale', () => {
    expect(appWith({ locale: 'en_US.UTF-8' }).getLocale()).toBe('en-US');
  });

  test('getSystemLocale matches getLocale', () => {
    const a = appWith({ locale: 'fr-FR' });
    expect(a.getSystemLocale()).toBe('fr-FR');
  });

  test('getLocaleCountryCode derives the region', () => {
    expect(appWith({ locale: 'en-US' }).getLocaleCountryCode()).toBe('US');
  });

  test('getPreferredSystemLanguages reflects the environment', () => {
    expect(
      appWith({
        platform: 'linux',
        env: { LANGUAGE: 'fr_FR:en_US' },
      }).getPreferredSystemLanguages(),
    ).toEqual(['fr-FR', 'en-US']);
  });
});

describe('App.isPackaged', () => {
  test('is false under the dev runner', () => {
    expect(appWith({ execPath: '/opt/homebrew/bin/bun' }).isPackaged).toBe(false);
  });

  test('is true inside a compiled binary', () => {
    expect(appWith({ mainScript: '/$bunfs/root/Demo' }).isPackaged).toBe(true);
  });
});

describe('App.relaunch', () => {
  test("defaults to this launch's arguments, argv minus the executable, as in Electron", () => {
    const calls: string[][] = [];
    const a = appWith({ mainScript: '/$bunfs/root/Demo', relaunch: (_, args) => calls.push(args) });
    const saved = process.argv;
    // A packaged argv after bootstrap dropped Bun's embedded entry.
    process.argv = ['/Applications/Demo.app/Contents/MacOS/Demo', 'notes.txt'];
    try {
      a.relaunch();
    } finally {
      process.argv = saved;
    }
    expect(calls).toEqual([['notes.txt']]);
  });

  test('relaunches with the env execPath', () => {
    const calls: string[] = [];
    appWith({ execPath: '/bin/myapp', relaunch: (execPath) => calls.push(execPath) }).relaunch();
    expect(calls).toEqual(['/bin/myapp']);
  });

  test('honors execPath and args overrides', () => {
    const calls: Array<[string, string[]]> = [];
    const a = new App();
    setAppEnvironmentForTesting(
      a,
      fakeEnv({
        relaunch: (execPath, args) => {
          calls.push([execPath, args]);
        },
      }),
    );
    a.relaunch({ execPath: '/custom', args: ['--restart'] });
    expect(calls).toEqual([['/custom', ['--restart']]]);
  });
});

describe('App single-instance lock', () => {
  const inertBackend: LockBackend = {
    tryCreateLock: () => false,
    readLock: () => undefined,
    isAlive: () => false,
    clearLock: () => undefined,
    startServer: () => undefined,
    handOff: () => true,
    notify: async () => undefined,
    sleep: () => undefined,
    stop: () => undefined,
  };

  /** A primary manager over a fake backend; `deliver` plays a peer's message. */
  const primary = (): { manager: SingleInstanceManager; deliver: (json: string) => void } => {
    let onMessage: ((json: string) => void) | undefined;
    const backend: LockBackend = {
      ...inertBackend,
      tryCreateLock: () => true,
      startServer: (_path, cb) => {
        onMessage = cb;
      },
    };
    return {
      manager: new SingleInstanceManager(backend, { lockPath: '/l', socketPath: '/s', pid: 1 }),
      deliver: (json) => onMessage?.(json),
    };
  };

  const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

  test('emits second-instance with argv/cwd/data when a peer connects', async () => {
    const a = new App();
    markAppReady(a);
    const fixture = primary();
    setAppSingleInstanceForTesting(a, fixture.manager);
    let captured: { argv: string[]; cwd: string; data: unknown } | undefined;
    a.on('second-instance', (_event: unknown, argv: string[], cwd: string, data: unknown) => {
      captured = { argv, cwd, data };
    });
    a.requestSingleInstanceLock();
    fixture.deliver(encodePayload({ argv: ['p', 'q'], cwd: '/peer', additionalData: { z: 1 } }));
    expect(captured).toBeUndefined();
    await flush();
    expect(captured).toEqual({ argv: ['p', 'q'], cwd: '/peer', data: { z: 1 } });
  });

  test('a secondary quitting at once exits after its asynchronous hand-off', async () => {
    const exits: number[] = [];
    const a = appWith({ exit: (code) => exits.push(code) });
    let delivered: () => void = () => undefined;
    const backend: LockBackend = {
      ...inertBackend,
      handOff: () => undefined,
      readLock: () => ({ pid: 42, ageMs: 60_000 }),
      isAlive: () => true,
      notify: () =>
        new Promise<void>((resolve) => {
          delivered = resolve;
        }),
    };
    setAppSingleInstanceForTesting(
      a,
      new SingleInstanceManager(backend, { lockPath: '/l', socketPath: '/s', pid: 1 }),
    );
    expect(a.requestSingleInstanceLock()).toBe(false);
    a.quit();
    expect(exits).toEqual([]);
    delivered();
    await Bun.sleep(0);
    expect(exits).toEqual([0]);
  });

  test('holds second-instance until after ready', async () => {
    const a = new App();
    const fixture = primary();
    setAppSingleInstanceForTesting(a, fixture.manager);
    const order: string[] = [];
    a.on('ready', () => order.push('ready'));
    a.on('second-instance', () => order.push('second-instance'));
    a.requestSingleInstanceLock();
    fixture.deliver(encodePayload({ argv: [], cwd: '/peer', additionalData: undefined }));
    await flush();
    markAppReady(a);
    await flush();
    expect(order).toEqual(['ready', 'second-instance']);
  });
});

describe('App macOS desktop integration', () => {
  type DesktopCalls = { badges: string[] };
  type Policy = 'regular' | 'accessory' | 'prohibited';

  /** Install a fake native app (optionally with macOS appKit) and record calls. */
  const install = (withAppKit: boolean): DesktopCalls => {
    const calls: DesktopCalls = { badges: [] };
    let dockBadge = '';
    let policy: Policy = 'regular';
    const appKit: NativeAppKit = {
      setActivationPolicy: (next) => {
        policy = next;
      },
      activationPolicy: () => policy,
      hide: () => undefined,
      show: () => undefined,
      isHidden: () => true,
      isActive: () => true,
      setDockBadge: (label) => {
        dockBadge = label;
        calls.badges.push(label);
      },
      getDockBadge: () => dockBadge,
      bounceDock: () => undefined,
    };
    const native: NativeApplication = {
      start: () => undefined,
      onReady: (cb) => cb(),
      createWindow: () => {
        throw new Error('createWindow unused in desktop tests');
      },
      quit: () => undefined,
      ...(withAppKit ? { appKit } : {}),
    };
    setNativeAppForTesting(native);
    return calls;
  };

  afterEach(() => setNativeAppForTesting(undefined));

  test('isHidden/isActive reflect appKit', () => {
    install(true);
    const a = new App();
    expect(a.isHidden()).toBe(true);
    expect(a.isActive()).toBe(true);
  });

  test('dock.hide and dock.show switch the activation policy, and isVisible reads it', async () => {
    install(true);
    const a = new App();
    const dock = a.dock;
    dock?.hide();
    expect(dock?.isVisible()).toBe(false);
    await dock?.show();
    expect(dock?.isVisible()).toBe(true);
    a.setActivationPolicy('prohibited');
    expect(dock?.isVisible()).toBe(false);
  });

  test('setAppUserModelId reaches a backend that has app ids, and is a no-op on one without', () => {
    const ids: string[] = [];
    setNativeAppForTesting({
      start: () => undefined,
      onReady: (cb) => cb(),
      createWindow: () => {
        throw new Error('createWindow unused');
      },
      quit: () => undefined,
      setAppUserModelId: (id) => ids.push(id),
    });
    new App().setAppUserModelId('com.example.demo');
    expect(ids).toEqual(['com.example.demo']);
    install(true);
    expect(() => new App().setAppUserModelId('com.example.demo')).not.toThrow();
  });

  test('setBadgeCount shows on the dock and caches the value', () => {
    const calls = install(true);
    const a = new App();
    expect(a.setBadgeCount(5)).toBe(true);
    expect(calls.badges.at(-1)).toBe('5');
    expect(a.getBadgeCount()).toBe(5);
    expect(a.badgeCount).toBe(5);
    a.setBadgeCount(0);
    expect(calls.badges.at(-1)).toBe('');
  });

  test('without appKit (non-macOS) the macOS ops are inert but badge caches', () => {
    install(false);
    const a = new App();
    expect(a.dock).toBeUndefined();
    expect(a.isHidden()).toBe(false);
    expect(a.isActive()).toBe(false);
    expect(a.setBadgeCount(9)).toBe(false);
    expect(a.getBadgeCount()).toBe(9);
  });
});

describe('App.applicationMenu', () => {
  afterEach(() => {
    setMenuRealizerForTesting(undefined);
    resetApplicationMenuForTesting();
  });

  test('reads back the menu it was assigned, then null once cleared', () => {
    setMenuRealizerForTesting({ realize: () => 1n, setApplicationMenu: () => undefined });
    const a = new App();
    const menu = new Menu();
    a.applicationMenu = menu;
    expect(a.applicationMenu).toBe(menu);
    a.applicationMenu = null;
    expect(a.applicationMenu).toBeNull();
  });
});

describe('App.exit', () => {
  test('destroys every window and emits quit, but neither before-quit nor will-quit', async () => {
    const exits: number[] = [];
    const a = appWith({ exit: (code) => exits.push(code) });
    const order: string[] = [];
    setAppWindowCloser(a, (mode) => {
      order.push(`windows ${mode}`);
      return true;
    });
    setAppShutdownHook(a, async () => {
      order.push('shutdown');
    });
    for (const name of ['before-quit', 'will-quit', 'quit']) {
      a.on(name, (_event: unknown, code?: number) => order.push(`${name} ${code}`));
    }
    a.exit(3);
    await Bun.sleep(0);
    expect(order).toEqual(['windows destroy', 'quit 3', 'shutdown']);
    expect(exits).toEqual([3]);
  });

  test('an exit from a quit listener ends the quit: quit fires once, then one exit', async () => {
    const exits: number[] = [];
    const a = appWith({ exit: (code) => exits.push(code) });
    const heard: string[] = [];
    a.on('before-quit', () => a.exit(9));
    a.on('will-quit', () => heard.push('will-quit'));
    a.on('quit', (_event: unknown, code: number) => heard.push(`quit ${code}`));
    a.quit();
    await Bun.sleep(0);
    expect(heard).toEqual(['quit 9']);
    expect(exits).toEqual([9]);
  });

  test('calls the environment exit with the given code', () => {
    let code = -1;
    const a = new App();
    setAppEnvironmentForTesting(
      a,
      fakeEnv({
        exit: (c) => {
          code = c;
        },
      }),
    );
    a.exit(7);
    expect(code).toBe(7);
  });

  test('defaults the exit code to 0', () => {
    let code = -1;
    const a = new App();
    setAppEnvironmentForTesting(
      a,
      fakeEnv({
        exit: (c) => {
          code = c;
        },
      }),
    );
    a.exit();
    expect(code).toBe(0);
  });
});
