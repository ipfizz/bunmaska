import { describe, expect, test } from 'bun:test';
import { loadGtkFFI } from '../../../src/main/platform/linux/gtk-ffi';
import { createLinuxApplication } from '../../../src/main/platform/linux/linux-backend';
import { pump, pumpUntil } from '../../helpers/gtk-pump';

/**
 * `webContents.capturePage` on a real WebKitGTK view: snapshot the visible
 * viewport and assert real PNG bytes come back. Runs only in CI ubuntu under
 * `xvfb-run -a`; inert elsewhere via `describe.skipIf`.
 */

const hasDisplay = process.platform === 'linux' && loadGtkFFI().symbols.gtk_init_check() !== 0;

describe.skipIf(!hasDisplay)('capturePage over a real WebKitGTK webview', () => {
  test('resolves non-empty bytes starting with the PNG signature', async () => {
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({ width: 400, height: 300, title: 'capture', show: true });
    const contents = window.webContents;
    try {
      let didFinish = false;
      contents.onNavigation((event) => {
        if (event.type === 'did-finish-load') {
          didFinish = true;
        }
      });
      contents.loadHTML(
        '<!doctype html><html><body style="background:#ff0000">capture</body></html>',
        'about:blank',
      );
      await pumpUntil(() => didFinish, 20000);
      expect(didFinish).toBe(true);

      const promise = contents.capturePage();
      let settled = false;
      void promise
        .catch(() => undefined)
        .finally(() => {
          settled = true;
        });
      await pumpUntil(() => settled, 30000);
      const png = await promise;
      expect(png.length).toBeGreaterThan(8);
      expect([...png.subarray(0, 4)]).toEqual([0x89, 0x50, 0x4e, 0x47]);
    } finally {
      window.close();
      await pump(100);
      app.quit();
    }
  });
});
