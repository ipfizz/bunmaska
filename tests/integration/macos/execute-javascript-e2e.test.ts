import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentPlatform } from '../../../src/common/platform';
import { BrowserWindow } from '../../../src/main/api/browser-window';
import { resetBootstrapForTesting } from '../../../src/main/bootstrap';
import { nativeApp, setNativeAppForTesting } from '../../../src/main/native-app';
import { installSafeAppExit, keepAppAlive } from '../../helpers/safe-app-exit';
import { settled } from '../../helpers/settled';

// executeJavaScript, insertCSS and the load promises on a real WKWebView, under the CSP
// Electron's quick start ships: no 'unsafe-eval' for scripts, no inline styles.

const page = (title: string): string => `<!doctype html><html><head>
<meta http-equiv="Content-Security-Policy" content="default-src 'self'; script-src 'self'">
<title>${title}</title></head><body>${title}</body></html>`;

const withDeadline = <T>(promise: Promise<T>, what: string): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), 8000)),
  ]);

if (currentPlatform() === 'macos') {
  describe('executeJavaScript, insertCSS and loads under a strict CSP', () => {
    let dir: string;
    let win: BrowserWindow;
    let stopKeepAlive = (): void => undefined;
    const exec = (code: string): Promise<unknown> =>
      withDeadline(win.webContents.executeJavaScript(code), code);

    beforeAll(async () => {
      setNativeAppForTesting(undefined);
      resetBootstrapForTesting();
      installSafeAppExit();
      stopKeepAlive = keepAppAlive();
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-exec-'));
      writeFileSync(join(dir, 'strict.html'), page('Strict Page'));
      writeFileSync(join(dir, 'other.html'), page('Other Page'));
      win = new BrowserWindow({ width: 360, height: 240, title: 'exec-js' });
      await withDeadline(win.loadFile(join(dir, 'strict.html')), 'the first load');
    });

    afterAll(() => {
      win.close();
      stopKeepAlive();
      nativeApp().quit();
      rmSync(dir, { recursive: true, force: true });
    });

    test('an expression, a Promise and an object resolve with eval refused', async () => {
      expect(await exec('document.title')).toBe('Strict Page');
      expect(await exec('new Promise((r) => setTimeout(() => r("later"), 10))')).toBe('later');
      expect(await exec('({ a: 1, b: [2, 3], c: "x" })')).toEqual({ a: 1, b: [2, 3], c: 'x' });
    });

    test('a statement list runs natively and resolves to its completion value', async () => {
      expect(await exec('const parts = [document.title, 2]; parts.join(":")')).toBe(
        'Strict Page:2',
      );
    });

    test('a throw rejects with its message, as an expression or a statement', async () => {
      expect(await settled(exec('(() => { throw new Error("boom"); })()'))).toThrow('boom');
      expect(await settled(exec('throw new Error("bang")'))).toThrow('bang');
    });

    test('insertCSS applies under default-src, and removeInsertedCSS takes it back', async () => {
      const background = 'getComputedStyle(document.body).backgroundColor';
      const key = await withDeadline(
        win.webContents.insertCSS('body { background-color: rgb(1, 2, 3); }'),
        'insertCSS',
      );
      expect(await exec(background)).toBe('rgb(1, 2, 3)');
      await withDeadline(win.webContents.removeInsertedCSS(key), 'removeInsertedCSS');
      expect(await exec(background)).toBe('rgba(0, 0, 0, 0)');
    });

    test('a script issued right after loadFile runs in the new page', async () => {
      void win.loadFile(join(dir, 'other.html'));
      expect(await exec('document.title')).toBe('Other Page');
    });

    test('a load replaced by another rejects with ERR_ABORTED; a missing file fails', async () => {
      const replaced = win.loadFile(join(dir, 'strict.html'));
      const replacing = win.loadFile(join(dir, 'other.html'));
      expect(await settled(replaced)).toThrow(
        expect.objectContaining({ code: 'ERR_ABORTED', errno: -3 }),
      );
      await withDeadline(replacing, 'the replacing load');
      expect(
        await settled(withDeadline(win.loadFile(join(dir, 'missing.html')), 'missing')),
      ).toThrow(expect.objectContaining({ code: 'ERR_FILE_NOT_FOUND', errno: -6 }));
    });

    test('a pending script rejects when the page navigates away', async () => {
      await withDeadline(win.loadFile(join(dir, 'strict.html')), 'reload');
      const pending = win.webContents.executeJavaScript('new Promise(() => {})');
      await Bun.sleep(50);
      void win.loadFile(join(dir, 'other.html'));
      expect(await settled(withDeadline(pending, 'the pending script'))).toThrow();
    });
  });
}
