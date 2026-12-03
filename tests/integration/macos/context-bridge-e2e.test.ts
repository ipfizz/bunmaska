import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { createMacOSApplication } from '../../../src/main/platform/macos/cocoa-backend';
import type { NativeApplication, NativeWebContents } from '../../../src/main/platform/native';

/**
 * Electron's contextBridge contract on a real WKWebView, through the injected host: page calls
 * return synchronously, a page callback runs when the preload calls it, nested objects keep
 * their functions, errors and promises cross, a key the window has is refused, and the page
 * still cannot reach `__bunmaska`.
 */

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const withDeadline = <T>(promise: Promise<T>, ms: number): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error('timed out')), ms)),
  ]);

// Isolated world: the REAL injected exposeInMainWorld, with every shape the page checks.
const ISOLATED_PRELOAD = `var listeners = [];
window.__bunmaska.exposeInMainWorld('myApi', {
  add: function (a, b) { return a + b; },
  version: 7,
  nested: { deeper: { twice: function (n) { return n * 2; } } },
  onTick: function (callback) {
    listeners.push(callback);
    return function () { listeners.splice(listeners.indexOf(callback), 1); };
  },
  tick: function (n) { return listeners.map(function (callback) { return callback(n); }); },
  later: function () { return Promise.resolve('done'); },
  boom: function () { throw new RangeError('kaboom'); },
});
window.__bunmaska.exposeInMainWorld('platformName', 'darwin');
var refusal = 'no throw';
try {
  window.__bunmaska.exposeInMainWorld('location', {});
} catch (error) {
  refusal = error.message;
}
window.__bunmaska.exposeInMainWorld('refusal', refusal);`;

// Page world: a sync-only bridge result that came back as a Promise would serialize as {}.
const PAGE_SCRIPT = `(function () {
  var api = window.myApi;
  if (!api) {
    return null;
  }
  var seen = [];
  var off = api.onTick(function (n) { seen.push(n); return n + 1; });
  var ticked = api.tick(5);
  off();
  var boom = null;
  try {
    api.boom();
  } catch (error) {
    boom = [error instanceof Error, error.name, error.message];
  }
  var sum = api.add(20, 22);
  return api.later().then(function (later) {
    return {
      sum: sum,
      version: api.version,
      twice: api.nested.deeper.twice(21),
      seen: seen,
      ticked: ticked,
      afterOff: api.tick(6),
      boom: boom,
      later: later,
      frozen: [Object.isFrozen(api), Object.isFrozen(api.nested.deeper)],
      platformName: window.platformName,
      refusal: window.refusal,
      bunmaska: typeof window.__bunmaska,
    };
  });
})()`;

if (currentPlatform() === 'macos') {
  describe('contextBridge cross-world proxy end-to-end', () => {
    let app: NativeApplication;
    let contents: NativeWebContents;

    beforeAll(() => {
      app = createMacOSApplication();
      app.start();
      const win = app.createWindow({
        width: 400,
        height: 300,
        title: 'context-bridge',
        show: true,
        preloadScript: ISOLATED_PRELOAD,
      });
      contents = win.webContents;
    });

    afterAll(() => {
      app.quit();
    });

    test('page calls are synchronous, callbacks reach the page and __bunmaska stays hidden', async () => {
      contents.loadHTML('<html><body>cb</body></html>', 'about:blank');
      const deadline = Date.now() + 8000;
      let result: unknown = null;
      while (result === null && Date.now() < deadline) {
        await delay(100);
        result = await withDeadline(contents.executeJavaScript(PAGE_SCRIPT), 3000).catch(
          () => null,
        );
      }
      expect(result).toEqual({
        sum: 42,
        version: 7,
        twice: 42,
        seen: [5],
        ticked: [6],
        afterOff: [],
        boom: [true, 'RangeError', 'kaboom'],
        later: 'done',
        frozen: [true, true],
        platformName: 'darwin',
        refusal: 'Cannot bind an API on top of an existing property on the window object',
        bunmaska: 'undefined',
      });
    }, 20000);
  });
}
