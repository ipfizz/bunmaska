import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { resetLogger, setLogSink } from '../../../../src/common/logger';
import { app, resetAppForTesting } from '../../../../src/main/api/app';
import { BrowserWindow } from '../../../../src/main/api/browser-window';
import { resetWindowRegistryForTesting } from '../../../../src/main/api/browser-window-registry';
import {
  resetApplicationMenuForTesting,
  setMenuRealizerForTesting,
} from '../../../../src/main/api/menu';
import { resetSessionForTesting, session } from '../../../../src/main/api/session';
import { resetWebContentsIdsForTesting } from '../../../../src/main/api/web-contents';
import type { WindowOpenHandlerResult } from '../../../../src/main/api/window-open';
import { resetBootstrapForTesting } from '../../../../src/main/bootstrap';
import { setNativeAppForTesting } from '../../../../src/main/native-app';
import type { NativeWindowOpenRequest } from '../../../../src/main/platform/native';
import { type FakeWindow, makeFakeApp, makeFakeWindow } from '../../../helpers/fake-native-app';
import { armInertObservers, inertMenuRealizer } from '../../../helpers/inert-observers';
import { installSafeAppExit } from '../../../helpers/safe-app-exit';

let fakeApp: ReturnType<typeof makeFakeApp>;

beforeEach(() => {
  armInertObservers();
  setMenuRealizerForTesting(inertMenuRealizer);
  resetWindowRegistryForTesting();
  resetWebContentsIdsForTesting();
  resetBootstrapForTesting();
  installSafeAppExit();
  fakeApp = makeFakeApp();
  setNativeAppForTesting(fakeApp.native);
});

afterEach(() => {
  setNativeAppForTesting(undefined);
  setMenuRealizerForTesting(undefined);
  resetApplicationMenuForTesting();
  resetAppForTesting(app);
  resetSessionForTesting(session.defaultSession);
  resetLogger();
});

/** A window.open as an engine that hosts popups asks it; `popups` gets each view it builds. */
const popupRequest = (url: string, extra: Omit<NativeWindowOpenRequest, 'url'> = {}) => {
  const popups: FakeWindow[] = [];
  const request: NativeWindowOpenRequest = {
    url,
    ...extra,
    createWindow: (options) => {
      const window = makeFakeWindow(options);
      popups.push(window);
      return window;
    },
  };
  return { request, popups };
};

/** An opener window and a way to fire its page's window.open. */
const opener = () => {
  const window = new BrowserWindow();
  const native = fakeApp.windows.at(-1);
  if (native === undefined) {
    throw new Error('no native window was created');
  }
  return { window, open: (request: NativeWindowOpenRequest) => native.fireWindowOpen(request) };
};

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('window.open', () => {
  test("with no handler the page gets an 800x600 popup built from the engine's view", () => {
    const { open } = opener();
    const { request, popups } = popupRequest('https://popup.test/');
    open(request);
    expect(popups).toHaveLength(1);
    expect(fakeApp.created).toHaveLength(1);
    expect(popups[0]?.isVisible()).toBe(true);
    expect(BrowserWindow.getAllWindows()[1]?.getSize()).toEqual([800, 600]);
  });

  test('the handler gets the request details, with defaults where the engine says nothing', () => {
    const { window, open } = opener();
    const seen: unknown[] = [];
    window.webContents.setWindowOpenHandler((details) => {
      seen.push(details);
      return { action: 'deny' };
    });
    open({ url: 'https://popup.test/a' });
    open({ url: 'https://popup.test/b', features: 'width=400', disposition: 'new-window' });
    const referrer = { url: 'about:blank', policy: 'strict-origin-when-cross-origin' };
    expect(seen).toEqual([
      {
        url: 'https://popup.test/a',
        frameName: '',
        features: '',
        disposition: 'foreground-tab',
        referrer,
      },
      {
        url: 'https://popup.test/b',
        frameName: '',
        features: 'width=400',
        disposition: 'new-window',
        referrer,
      },
    ]);
  });

  test('did-create-window gets the popup window and how it was made', () => {
    const { window, open } = opener();
    window.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: { title: 'Sign in' },
    }));
    const created: unknown[][] = [];
    window.webContents.on('did-create-window', (...args: unknown[]) => created.push(args));
    const { request } = popupRequest('https://auth.test/login', {
      features: 'width=400,height=500',
      disposition: 'new-window',
    });
    open(request);
    expect(created).toEqual([
      [
        BrowserWindow.getAllWindows()[1],
        {
          url: 'https://auth.test/login',
          frameName: '',
          options: { width: 400, height: 500, title: 'Sign in' },
          referrer: { url: 'about:blank', policy: 'strict-origin-when-cross-origin' },
          disposition: 'new-window',
        },
      ],
    ]);
  });

  test("the page's features place and size the popup, under the handler's options", () => {
    const { window, open } = opener();
    window.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      overrideBrowserWindowOptions: { height: 250 },
    }));
    open(
      popupRequest('https://popup.test/', { features: 'left=10,top=20,width=300,height=200' })
        .request,
    );
    expect(BrowserWindow.getAllWindows()[1]?.getBounds()).toEqual({
      x: 10,
      y: 20,
      width: 300,
      height: 250,
    });
  });

  test('deny, a throwing handler, or an answer that is no allow object opens nothing', () => {
    const { window, open } = opener();
    const answers: unknown[] = [{ action: 'deny' }, undefined, null, 'allow', { action: 'open' }];
    const handlers = [
      ...answers.map((answer) => () => answer as WindowOpenHandlerResult),
      (): WindowOpenHandlerResult => {
        throw new Error('boom');
      },
    ];
    const errors: string[] = [];
    setLogSink((record) => errors.push(record.message));
    for (const handler of handlers) {
      window.webContents.setWindowOpenHandler(handler);
      const { request, popups } = popupRequest('https://popup.test/');
      open(request);
      expect(popups).toEqual([]);
    }
    expect(BrowserWindow.getAllWindows()).toHaveLength(1);
    expect(errors).toHaveLength(5);
  });

  test('the popup closes a tick after its opener, and the app hears window-all-closed once', async () => {
    const { window, open } = opener();
    open(popupRequest('https://popup.test/').request);
    const popup = BrowserWindow.getAllWindows()[1];
    let allClosed = 0;
    app.on('window-all-closed', () => {
      allClosed += 1;
    });
    window.close();
    expect(popup?.isDestroyed()).toBe(false);
    await flush();
    expect(popup?.isDestroyed()).toBe(true);
    expect(allClosed).toBe(1);
  });

  test('outlivesOpener keeps the popup open after its opener closes', async () => {
    const { window, open } = opener();
    window.webContents.setWindowOpenHandler(() => ({ action: 'allow', outlivesOpener: true }));
    open(popupRequest('https://popup.test/').request);
    window.close();
    await flush();
    expect(BrowserWindow.getAllWindows()).toHaveLength(1);
  });

  test('createWindow builds the popup instead, and did-create-window stays quiet', async () => {
    const { window, open } = opener();
    window.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      createWindow: (options) => new BrowserWindow({ ...options, title: 'Tab' }).webContents,
    }));
    let created = 0;
    window.webContents.on('did-create-window', () => {
      created += 1;
    });
    const { request, popups } = popupRequest('https://popup.test/');
    open(request);
    expect(popups).toHaveLength(1);
    expect(BrowserWindow.getAllWindows()[1]?.getTitle()).toBe('Tab');
    expect(created).toBe(0);
    window.close();
    await flush();
    expect(BrowserWindow.getAllWindows()).toEqual([]);
  });

  test('a createWindow that throws leaves the next window an ordinary one', () => {
    const { window, open } = opener();
    window.webContents.setWindowOpenHandler(() => ({
      action: 'allow',
      createWindow: () => {
        throw new Error('no tabs here');
      },
    }));
    setLogSink(() => undefined);
    const { request, popups } = popupRequest('https://popup.test/');
    open(request);
    new BrowserWindow();
    expect(popups).toEqual([]);
    expect(fakeApp.created).toHaveLength(2);
  });

  test('an engine that cannot host a popup refuses it with a warning', () => {
    const { open } = opener();
    const warnings: string[] = [];
    setLogSink((record) => warnings.push(record.message));
    open({ url: 'https://popup.test/' });
    expect(BrowserWindow.getAllWindows()).toHaveLength(1);
    expect(warnings).toEqual([expect.stringContaining('https://popup.test/')]);
  });
});
