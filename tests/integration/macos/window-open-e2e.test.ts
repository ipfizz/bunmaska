import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentPlatform } from '../../../src/common/platform';
import { BrowserWindow } from '../../../src/main/api/browser-window';
import { resetBootstrapForTesting } from '../../../src/main/bootstrap';
import { nativeApp, setNativeAppForTesting } from '../../../src/main/native-app';
import { installSafeAppExit, keepAppAlive } from '../../helpers/safe-app-exit';

const withDeadline = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms)),
  ]);

const next = (emitter: EventEmitter, event: string): Promise<unknown[]> =>
  withDeadline(
    new Promise<unknown[]>((resolve) => emitter.once(event, (...args) => resolve(args))),
    8000,
    event,
  );

/** Polls `read` until it gives `expected`, for state only the page can report. */
const until = async (read: () => Promise<unknown>, expected: unknown, what: string) => {
  const deadline = Date.now() + 8000;
  let last: unknown;
  while (Date.now() < deadline) {
    last = await read();
    if (last === expected) {
      return;
    }
    await Bun.sleep(50);
  }
  throw new Error(`${what}: still ${JSON.stringify(last)}`);
};

const html = (body: string): Response =>
  new Response(`<!doctype html>${body}`, { headers: { 'content-type': 'text/html' } });

let stopKeepAlive = (): void => undefined;

if (currentPlatform() === 'macos') {
  describe('window.open over a real BrowserWindow', () => {
    let server: ReturnType<typeof Bun.serve>;
    let base = '';
    let dir = '';

    beforeAll(() => {
      setNativeAppForTesting(undefined);
      resetBootstrapForTesting();
      installSafeAppExit();
      stopKeepAlive = keepAppAlive();
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-window-open-'));
      writeFileSync(
        join(dir, 'popup-preload.js'),
        "require('electron').contextBridge.exposeInMainWorld('preloaded', 'yes');",
      );
      server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: (request) =>
          new URL(request.url).pathname === '/popup'
            ? html(
                "<title>popup</title><script>opener.postMessage('hi from ' + name, '*')</script>",
              )
            : new URL(request.url).pathname === '/preloaded'
              ? html("<script>opener.postMessage('preload: ' + window.preloaded, '*')</script>")
              : html(
                  '<title>opener</title><script>addEventListener("message", (e) => { document.title = e.data })</script>',
                ),
      });
      base = `http://127.0.0.1:${server.port}`;
    });

    afterAll(() => {
      rmSync(dir, { recursive: true, force: true });
      server.stop(true);
      stopKeepAlive();
      nativeApp().quit();
    });

    test('the page gets a WindowProxy, the popup posts back to its opener, did-create-window fires', async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      try {
        await win.loadURL(`${base}/`);
        win.webContents.setWindowOpenHandler(() => ({
          action: 'allow',
          overrideBrowserWindowOptions: { show: false },
        }));
        const created = next(win.webContents, 'did-create-window');
        const opened = await win.webContents.executeJavaScript(
          "window.popup = window.open('/popup', 'auth', 'width=320,height=200'); window.popup !== null",
        );
        expect(opened).toBe(true);
        const [popup, details] = await created;
        expect(popup).toBeInstanceOf(BrowserWindow);
        expect(details).toEqual({
          url: `${base}/popup`,
          frameName: '',
          options: { width: 320, height: 200, show: false },
          referrer: { url: `${base}/`, policy: 'strict-origin-when-cross-origin' },
          disposition: 'new-window',
        });
        await until(
          () => win.webContents.executeJavaScript('document.title'),
          'hi from auth',
          'the post',
        );
        const child = popup as BrowserWindow;
        expect(child.webContents.getURL()).toBe(`${base}/popup`);
        child.close();
        await until(() => win.webContents.executeJavaScript('window.popup.closed'), true, 'closed');
      } finally {
        win.close();
      }
    }, 20000);

    test('a popup runs the preload its handler names, from its first page on', async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      try {
        await win.loadURL(`${base}/`);
        win.webContents.setWindowOpenHandler(() => ({
          action: 'allow',
          overrideBrowserWindowOptions: {
            show: false,
            webPreferences: { preload: join(dir, 'popup-preload.js') },
          },
        }));
        const created = next(win.webContents, 'did-create-window');
        await win.webContents.executeJavaScript("window.open('/preloaded', 'p') !== null");
        const [popup] = (await created) as [BrowserWindow];
        await until(
          () => win.webContents.executeJavaScript('document.title'),
          'preload: yes',
          'the post',
        );
        popup.close();
      } finally {
        win.close();
      }
    }, 20000);

    test("the popup's window.close() closes it, and closing the opener closes the rest", async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      win.webContents.setWindowOpenHandler(() => ({
        action: 'allow',
        overrideBrowserWindowOptions: { show: false },
      }));
      await win.loadURL(`${base}/`);
      const first = next(win.webContents, 'did-create-window');
      await win.webContents.executeJavaScript("window.first = window.open('/popup', 'one'); true");
      const [closing] = (await first) as [BrowserWindow];
      const closed = next(closing, 'closed');
      void win.webContents.executeJavaScript('window.first.close()');
      await closed;
      const second = next(win.webContents, 'did-create-window');
      await win.webContents.executeJavaScript("window.open('/popup', 'two') !== null");
      const [orphan] = (await second) as [BrowserWindow];
      const gone = next(orphan, 'closed');
      win.close();
      await gone;
      expect(BrowserWindow.getAllWindows()).toEqual([]);
    }, 20000);
  });
}
