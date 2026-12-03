import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { BrowserWindow } from '../../../src/main/api/browser-window';
import { resetBootstrapForTesting } from '../../../src/main/bootstrap';
import { nativeApp, setNativeAppForTesting } from '../../../src/main/native-app';
import { msgSendReturnsU8 } from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { nsWindowTitled } from '../../helpers/macos-window';
import { installSafeAppExit, keepAppAlive } from '../../helpers/safe-app-exit';

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

let stopKeepAlive = (): void => undefined;

if (currentPlatform() === 'macos') {
  describe('BrowserWindow on the real macOS backend', () => {
    beforeAll(() => {
      // Ensure the real native backend is used (other suites may have injected a fake).
      setNativeAppForTesting(undefined);
      resetBootstrapForTesting();
      // A real app keeps running after its last window closes; without the
      // listener the default quit would stop the run loop under later tests.
      installSafeAppExit();
      stopKeepAlive = keepAppAlive();
    });

    afterAll(() => {
      stopKeepAlive();
      nativeApp().quit();
    });

    test('new BrowserWindow opens a visible native window', () => {
      const win = new BrowserWindow({ width: 520, height: 380, title: 'Integration', show: true });
      try {
        expect(win.isVisible()).toBe(true);
        expect(win.getTitle()).toBe('Integration');
        expect(win.getSize()).toEqual([520, 380]);
      } finally {
        win.close();
      }
    });

    test('loadURL drives webContents.getURL after the run loop pumps', async () => {
      const win = new BrowserWindow({ width: 400, height: 300, title: 'Load', show: true });
      try {
        win.loadURL('about:blank');
        await delay(250);
        expect(win.webContents.getURL()).toBe('about:blank');
      } finally {
        win.close();
      }
    });

    test("the session's default user agent is the one the page sees", async () => {
      const win = new BrowserWindow({ show: false });
      try {
        win.loadURL('about:blank');
        let seen: unknown = '';
        for (let waited = 0; seen === '' && waited < 5000; waited += 50) {
          await delay(50);
          seen = await win.webContents.executeJavaScript('navigator.userAgent').catch(() => '');
        }
        expect(seen).toBe(win.webContents.session.getUserAgent());
      } finally {
        win.close();
      }
    });

    test('webPreferences.devTools false keeps the inspector shut', async () => {
      const win = new BrowserWindow({
        title: 'no-devtools',
        show: false,
        webPreferences: { devTools: false },
      });
      try {
        win.webContents.openDevTools();
        await delay(300);
        const rt = cocoa();
        const webview = rt.msgSend(nsWindowTitled('no-devtools'), rt.selectors.get('contentView'));
        const inspector = rt.msgSend(webview, rt.selectors.get('_inspector'));
        expect(msgSendReturnsU8(inspector, rt.selectors.get('isVisible'))).toBe(0);
        expect(win.webContents.isDevToolsOpened()).toBe(false);
      } finally {
        win.close();
      }
    });

    test('the window is registered and discoverable via fromId', () => {
      const win = new BrowserWindow({ show: false });
      try {
        expect(BrowserWindow.fromId(win.id)).toBe(win);
      } finally {
        win.close();
      }
      expect(BrowserWindow.fromId(win.id)).toBeUndefined();
    });
  });
}
