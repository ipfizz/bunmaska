import { describe, expect, test } from 'bun:test';
import { requireGtkDisplay } from '../../helpers/require-gtk-display';
import { createLinuxApplication } from '../../../src/main/platform/linux/linux-backend';
import type { NativeApplication, NativeWebContents } from '../../../src/main/platform/native';

/**
 * `WebContents.executeJavaScript` on a real WebKitGTK web view, through WebKitGTK's own
 * async-function call and script evaluation, which a page's Content-Security-Policy never
 * governs. Runs only in CI ubuntu under `xvfb-run -a`; inert elsewhere via `describe.skipIf`.
 */

const isLinux = process.platform === 'linux';

/** Pump the run loop cooperatively for `ms` while yielding to Bun's loop. */
const pump = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Pump until `predicate()` is true or the budget elapses. */
const pumpUntil = async (predicate: () => boolean, budgetMs: number): Promise<void> => {
  const step = 20;
  for (let waited = 0; waited < budgetMs && !predicate(); waited += step) {
    await pump(step);
  }
};

describe.skipIf(!isLinux)('executeJavaScript over a real WebKitGTK webview', () => {
  test('expression, Promise, object round-trip, and throw all settle correctly', async () => {
    requireGtkDisplay();

    const app: NativeApplication = createLinuxApplication();
    app.start();
    const window = app.createWindow({
      width: 400,
      height: 300,
      title: 'linux-exec-js',
      show: true,
    });
    const contents: NativeWebContents = window.webContents;

    let didFinish = false;
    contents.onNavigation((navEvent) => {
      if (navEvent.type !== 'did-finish-load') {
        return;
      }
      didFinish = true;
    });
    contents.loadHTML('<!doctype html><html><body>exec</body></html>', 'about:blank');

    // Pump until the page is live. Generous budget: a cold WebKitGTK process under software-GL Xvfb can take
    // several seconds to fire did-finish-load on a loaded CI runner (a 5s budget
    // flaked). pumpUntil early-exits the instant the page is ready.
    await pumpUntil(() => didFinish, 20000);
    expect(didFinish).toBe(true);

    // Settle each exec by pumping the cooperative loop while awaiting it.
    const evalJs = async (code: string): Promise<unknown> => {
      const promise = contents.executeJavaScript(code);
      let done = false;
      void promise.finally(() => {
        done = true;
      });
      await pumpUntil(() => done, 10000);
      return promise;
    };

    expect(await evalJs('1 + 1')).toBe(2);
    expect(await evalJs('Promise.resolve("hi")')).toBe('hi');
    expect(await evalJs('({ a: 1, b: [2, 3], c: "x" })')).toEqual({ a: 1, b: [2, 3], c: 'x' });

    const throwing = contents.executeJavaScript('throw new Error("boom")');
    let threw = false;
    void throwing.catch(() => {
      threw = true;
    });
    await pumpUntil(() => threw, 10000);
    await expect(throwing).rejects.toThrow(/boom/);

    // Electron's quick-start CSP: no 'unsafe-eval', so a statement list runs as a native script.
    didFinish = false;
    contents.loadHTML(
      `<!doctype html><html><head><meta http-equiv="Content-Security-Policy"
        content="default-src 'self'; script-src 'self'"><title>Strict</title></head></html>`,
      'about:blank',
    );
    await pumpUntil(() => didFinish, 20000);
    expect(await evalJs('document.title')).toBe('Strict');
    expect(await evalJs('const parts = [document.title, 2]; parts.join(":")')).toBe('Strict:2');

    window.close();
    await pump(100);
    app.quit();
  });
});
