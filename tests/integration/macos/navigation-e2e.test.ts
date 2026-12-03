import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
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
      server = Bun.serve({
        port: 0,
        hostname: '127.0.0.1',
        fetch: async () => {
          await Bun.sleep(1500);
          return new Response('<!doctype html><title>Slow</title><body>slow</body>', {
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
  });
}
