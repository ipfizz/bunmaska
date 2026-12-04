import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { currentPlatform } from '../../../src/common/platform';
import { BrowserWindow } from '../../../src/main/api/browser-window';
import { ipcMain } from '../../../src/main/api/ipc-main';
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

let stopKeepAlive = (): void => undefined;

if (currentPlatform() === 'macos') {
  describe('navigation over a real BrowserWindow', () => {
    let dir: string;
    let server: ReturnType<typeof Bun.serve>;
    const page = (name: string): string => join(dir, name);

    beforeAll(() => {
      setNativeAppForTesting(undefined);
      resetBootstrapForTesting();
      installSafeAppExit();
      stopKeepAlive = keepAppAlive();
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-navigation-'));
      writeFileSync(page('a.html'), '<!doctype html><title>A</title><body>a</body>');
      writeFileSync(
        page('preload.js'),
        `const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('api', { who: () => ipcRenderer.invoke('nav:who') });`,
      );
      writeFileSync(page('b.html'), '<!doctype html><title>B</title><body>b</body>');
      server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async (request) => {
          const { pathname } = new URL(request.url);
          if (pathname === '/redirect') {
            return Response.redirect('/landing', 302);
          }
          if (pathname === '/slow') {
            await Bun.sleep(1500);
          }
          return new Response(`<!doctype html><title>${pathname}</title><body>served</body>`, {
            headers: { 'content-type': 'text/html' },
          });
        },
      });
    });

    afterAll(() => {
      server.stop(true);
      stopKeepAlive();
      nativeApp().quit();
      rmSync(dir, { recursive: true, force: true });
    });

    test('getURL stays on the page shown while the next one is still loading', async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      try {
        await win.loadFile(page('a.html'));
        const slow = `http://127.0.0.1:${server.port}/slow`;
        const started = next(win.webContents, 'did-start-loading');
        void win.webContents.executeJavaScript(`location.href = ${JSON.stringify(slow)}`);
        await started;
        expect(win.webContents.getURL()).toBe(pathToFileURL(page('a.html')).href);
        await next(win.webContents, 'did-navigate');
        expect(win.webContents.getURL()).toBe(slow);
      } finally {
        win.close();
      }
    }, 20000);

    test('the first page a window loads has nothing to go back to', async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      try {
        await win.loadFile(page('a.html'));
        expect(win.webContents.canGoBack()).toBe(false);
        await win.loadFile(page('b.html'));
        expect(win.webContents.canGoBack()).toBe(true);
      } finally {
        win.close();
      }
    }, 20000);

    test("an IPC event names its sender frame, read from the sending page's location", async () => {
      ipcMain.handle('nav:who', (event) => ({
        type: event.type,
        processId: event.processId,
        frameId: event.frameId,
        url: event.senderFrame?.url,
        origin: event.senderFrame?.origin,
        top: event.senderFrame?.top === event.senderFrame,
      }));
      const win = new BrowserWindow({
        width: 360,
        height: 240,
        show: false,
        webPreferences: { preload: page('preload.js') },
      });
      try {
        await win.loadFile(page('a.html'));
        const who = await withDeadline(
          win.webContents.executeJavaScript(`(async () => {
            for (let i = 0; i < 100 && !window.api; i += 1) await new Promise((r) => setTimeout(r, 20));
            history.pushState({}, '', '#moved');
            return window.api.who();
          })()`),
          8000,
          'the invoke',
        );
        expect(who).toEqual({
          type: 'frame',
          processId: win.webContents.id,
          frameId: 1,
          url: `${pathToFileURL(page('a.html')).href}#moved`,
          origin: 'file://',
          top: true,
        });
      } finally {
        ipcMain.removeHandler('nav:who');
        win.close();
      }
    }, 20000);

    test("the window takes the page's title unless a listener prevents it", async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false, title: 'Own' });
      try {
        const titled = next(win, 'page-title-updated');
        await win.loadFile(page('a.html'));
        expect((await titled).slice(1)).toEqual(['A', true]);
        expect(win.getTitle()).toBe('A');
        win.once('page-title-updated', (event: { preventDefault(): void }) =>
          event.preventDefault(),
        );
        const kept = next(win.webContents, 'page-title-updated');
        await win.webContents.executeJavaScript("document.title = 'B'");
        expect((await kept)[1]).toBe('B');
        expect(win.getTitle()).toBe('A');
        const changed = next(win, 'page-title-updated');
        await win.webContents.executeJavaScript("document.title = 'C'");
        await changed;
        expect(win.getTitle()).toBe('C');
      } finally {
        win.close();
      }
    }, 20000);

    test("the page's window.close() closes its window, through a close listener's veto", async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      await win.loadFile(page('a.html'));
      const vetoed = next(win, 'close');
      win.once('close', (event: { preventDefault(): void }) => event.preventDefault());
      void win.webContents.executeJavaScript('window.close()');
      await vetoed;
      await Bun.sleep(100);
      expect(win.isDestroyed()).toBe(false);
      const closed = next(win, 'closed');
      void win.webContents.executeJavaScript('window.close()');
      await closed;
      expect(win.isDestroyed()).toBe(true);
    }, 20000);

    test("will-navigate vetoes a navigation the page starts, never the app's own loads", async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      const [aUrl, bUrl] = [pathToFileURL(page('a.html')).href, pathToFileURL(page('b.html')).href];
      try {
        const asked: string[] = [];
        win.webContents.on('will-navigate', (event: { preventDefault(): void }, url: string) => {
          asked.push(url);
          if (url === bUrl) {
            event.preventDefault();
          }
        });
        await win.loadFile(page('a.html'));
        // A link the user follows, as an untrusted one in a rendered message.
        await win.webContents.executeJavaScript(
          "const link = document.createElement('a'); link.href = 'b.html'; document.body.append(link); link.click();",
        );
        await Bun.sleep(400);
        expect(win.webContents.getURL()).toBe(aUrl);
        expect(await win.webContents.executeJavaScript('document.title')).toBe('A');
        await win.webContents.executeJavaScript("location.hash = 'section'");
        await win.loadFile(page('b.html'));
        expect(win.webContents.getURL()).toBe(bUrl);
        const started = next(win.webContents, 'did-start-navigation');
        const navigated = next(win.webContents, 'did-navigate');
        void win.webContents.executeJavaScript("location.href = 'a.html'");
        expect((await started)[1]).toBe(aUrl);
        await navigated;
        expect(win.webContents.getURL()).toBe(aUrl);
        expect(asked).toEqual([bUrl, aUrl]);
      } finally {
        win.close();
      }
    }, 20000);

    test('a will-navigate listener may refuse a page and load another itself', async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      try {
        await win.loadFile(page('a.html'));
        win.webContents.once('will-navigate', (event: { preventDefault(): void }) => {
          event.preventDefault();
          void win.loadFile(page('b.html'));
        });
        const loaded = next(win.webContents, 'did-finish-load');
        void win.webContents.executeJavaScript("location.href = 'a.html?elsewhere'");
        await loaded;
        expect(win.webContents.getURL()).toBe(pathToFileURL(page('b.html')).href);
      } finally {
        win.close();
      }
    }, 20000);

    test('a server redirect is not asked about again, for the app or the page', async () => {
      const win = new BrowserWindow({ width: 360, height: 240, show: false });
      const origin = `http://127.0.0.1:${server.port}`;
      try {
        const asked: string[] = [];
        win.webContents.on('will-navigate', (_event: unknown, url: string) => asked.push(url));
        await win.loadURL(`${origin}/redirect`);
        expect(win.webContents.getURL()).toBe(`${origin}/landing`);
        const navigated = next(win.webContents, 'did-finish-load');
        void win.webContents.executeJavaScript("location.href = '/redirect?again'");
        await navigated;
        expect(asked).toEqual([`${origin}/redirect?again`]);
      } finally {
        win.close();
      }
    }, 20000);
  });
}
