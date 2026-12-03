import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentPlatform } from '../../../src/common/platform';
import { BrowserWindow } from '../../../src/main/api/browser-window';
import { resetBootstrapForTesting } from '../../../src/main/bootstrap';
import { nativeApp, setNativeAppForTesting } from '../../../src/main/native-app';
import { installSafeAppExit, keepAppAlive } from '../../helpers/safe-app-exit';

// A Vite build's output: a crossorigin module script, its import, a fetched JSON and a canvas
// image, all over file:// (Electron's grantFileProtocolExtraPrivileges default).
const APP_JS = `import { answer } from './dep.js';
try {
  const data = await (await fetch('./data.json')).json();
  const image = new Image();
  image.src = './dot.png';
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const context = canvas.getContext('2d');
  context.drawImage(image, 0, 0);
  window.result = { answer, n: data.n, pixel: Array.from(context.getImageData(0, 0, 1, 1).data) };
} catch (error) {
  window.result = { error: String(error) };
}
`;

const INDEX_HTML = `<!doctype html><html><head>
<script type="module" crossorigin src="./assets/app.js"
  onerror="window.result = { error: 'the module script did not load' }"></script>
</head><body>file url</body></html>`;

// A 1x1 opaque red RGBA PNG.
const RED_DOT =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

const POLL_RESULT = `(async () => {
  for (let i = 0; i < 200 && window.result === undefined; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return window.result ?? { error: 'no result' };
})()`;

const withDeadline = <T>(promise: Promise<T>, ms: number, what: string): Promise<T> =>
  Promise.race([
    promise,
    new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), ms)),
  ]);

let stopKeepAlive = (): void => undefined;

if (currentPlatform() === 'macos') {
  describe('a loadFile page over a real BrowserWindow', () => {
    let dir: string;
    let win: BrowserWindow;

    beforeAll(async () => {
      setNativeAppForTesting(undefined);
      resetBootstrapForTesting();
      installSafeAppExit();
      stopKeepAlive = keepAppAlive();
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-file-url-'));
      mkdirSync(join(dir, 'assets'));
      writeFileSync(join(dir, 'index.html'), INDEX_HTML);
      writeFileSync(join(dir, 'assets', 'app.js'), APP_JS);
      writeFileSync(join(dir, 'assets', 'dep.js'), 'export const answer = 42;\n');
      writeFileSync(join(dir, 'data.json'), '{ "n": 7 }');
      writeFileSync(join(dir, 'dot.png'), Buffer.from(RED_DOT, 'base64'));
      win = new BrowserWindow({ width: 360, height: 240, title: 'file-url' });
      const loaded = new Promise<void>((resolve) =>
        win.webContents.once('did-finish-load', resolve),
      );
      win.loadFile(join(dir, 'index.html'));
      await withDeadline(loaded, 8000, 'the page load');
    });

    afterAll(() => {
      win.close();
      stopKeepAlive();
      nativeApp().quit();
      rmSync(dir, { recursive: true, force: true });
    });

    test('runs module scripts and reads sibling files with fetch and an untainted canvas', async () => {
      const result = await withDeadline(
        win.webContents.executeJavaScript(POLL_RESULT),
        8000,
        'the module script',
      );
      expect(result).toEqual({ answer: 42, n: 7, pixel: [255, 0, 0, 255] });
    }, 20000);
  });
}
