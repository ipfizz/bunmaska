import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { createMacOSApplication } from '../../../src/main/platform/macos/cocoa-backend';
import { msgSendReturnsI64 } from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import type { NativeWindow } from '../../../src/main/platform/native';
import { loadPage, nsWindowTitled, webViewTitled } from '../../helpers/macos-window';
import { objcWeakRef } from '../../helpers/objc-weak';

const PAGE = '<body style="margin:0"><div id="v" style="width:90px;height:60px;background:#08f">';
/** macOS animates a window into and out of its fullscreen space. */
const TRANSITION_MS = 5_000;

/** Polls the page until `code` evaluates to `expected`, or the transition deadline passes. */
const pageReaches = async (
  win: NativeWindow,
  code: string,
  expected: unknown,
): Promise<unknown> => {
  let value: unknown;
  const deadline = performance.now() + TRANSITION_MS;
  do {
    await Bun.sleep(50);
    value = await win.webContents.executeJavaScript(code);
  } while (value !== expected && performance.now() < deadline);
  return value;
};

describe.skipIf(currentPlatform() !== 'macos')('the WKWebView a window hosts', () => {
  test('a killed page process reports render-process-gone, and WebKit does not reload the page', async () => {
    const app = createMacOSApplication();
    app.start();
    try {
      const win = app.createWindow({ width: 320, height: 240, title: 'crash', show: true });
      await loadPage(win, '<p>soon gone</p>');
      const events: string[] = [];
      win.webContents.onNavigation((event) => events.push(event.type));
      const rt = cocoa();
      const pid = msgSendReturnsI64(
        webViewTitled('crash'),
        rt.selectors.get('_webProcessIdentifier'),
      );
      expect(pid).toBeGreaterThan(0n);
      process.kill(Number(pid), 'SIGKILL');
      const deadline = performance.now() + TRANSITION_MS;
      while (events.length === 0 && performance.now() < deadline) {
        await Bun.sleep(50);
      }
      await Bun.sleep(500);
      expect(events).toEqual(['render-process-gone']);
      win.destroy();
    } finally {
      app.quit();
    }
  });

  test('an element goes fullscreen and back, and the page still resizes with its window', async () => {
    const app = createMacOSApplication();
    app.start();
    try {
      const win = app.createWindow({ width: 400, height: 300, title: 'fullscreen', show: true });
      await loadPage(win, PAGE);
      expect(await win.webContents.executeJavaScript('document.fullscreenEnabled')).toBe(true);
      const webview = webViewTitled('fullscreen');
      await win.webContents.executeJavaScript("document.getElementById('v').requestFullscreen()");
      expect(await pageReaches(win, 'document.fullscreenElement?.id', 'v')).toBe('v');
      await win.webContents.executeJavaScript('document.exitFullscreen()');
      expect(await pageReaches(win, 'document.fullscreenElement', null)).toBe(null);
      const rt = cocoa();
      const content = rt.msgSend(nsWindowTitled('fullscreen'), rt.selectors.get('contentView'));
      expect(rt.msgSend(webview, rt.selectors.get('superview'))).toBe(content);
      win.setSize(600, 500);
      expect(await pageReaches(win, 'innerWidth', 600)).toBe(600);
      win.destroy();
    } finally {
      app.quit();
    }
  }, 20_000);

  test('closing a window over a fullscreen element ends it and frees the view', async () => {
    const app = createMacOSApplication();
    app.start();
    try {
      const win = app.createWindow({
        width: 400,
        height: 300,
        title: 'fullscreen-close',
        show: true,
      });
      await loadPage(win, PAGE);
      const webview = objcWeakRef(webViewTitled('fullscreen-close'));
      const alive = (): boolean => {
        const object = webview();
        if (object !== 0n) {
          cocoa().msgSend(object, cocoa().selectors.get('release'));
        }
        return object !== 0n;
      };
      await win.webContents.executeJavaScript("document.getElementById('v').requestFullscreen()");
      expect(await pageReaches(win, 'document.fullscreenElement?.id', 'v')).toBe('v');
      win.close();
      const deadline = performance.now() + TRANSITION_MS;
      while (alive() && performance.now() < deadline) {
        await Bun.sleep(50);
      }
      expect(alive()).toBe(false);
    } finally {
      app.quit();
    }
  }, 20_000);
});
