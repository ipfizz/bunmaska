import { describe, expect, test } from 'bun:test';
import { requireGtkDisplay } from '../../helpers/require-gtk-display';
import { dispatchProtocolRequest, protocol } from '../../../src/main/api/protocol';
import { createLinuxApplication } from '../../../src/main/platform/linux/linux-backend';
import type { NativeApplication, NativeWebContents } from '../../../src/main/platform/native';

// Real WebKitGTK loads app:// pages from protocol.handle (CI: xvfb-run, software GL).

const isLinux = process.platform === 'linux';

const pump = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const pumpUntil = async (predicate: () => boolean, budgetMs: number): Promise<void> => {
  const step = 20;
  for (let waited = 0; waited < budgetMs && !predicate(); waited += step) {
    await pump(step);
  }
};

const SERVED_HTML = '<html><body><h1 id=x>HELLO</h1></body></html>';

describe.skipIf(!isLinux)('custom app:// scheme over real WebKitGTK', () => {
  test('loads app://host/index.html and reads the served DOM back', async () => {
    requireGtkDisplay();

    // Electron's handler shape: async, answering with a web Response.
    protocol.handle('app', async (request) => {
      const { pathname } = new URL(request.url);
      if (pathname === '/index.html') {
        return new Response(SERVED_HTML, { headers: { 'content-type': 'text/html' } });
      }
      if (pathname === '/legacy.txt') {
        return { data: 'LEGACY', mimeType: 'text/plain' };
      }
      return new Response('nope', { status: 404 });
    });

    const app: NativeApplication = createLinuxApplication();
    app.start();
    const window = app.createWindow({
      width: 400,
      height: 300,
      title: 'linux-protocol',
      show: true,
      protocol: { schemes: ['app'], dispatch: dispatchProtocolRequest },
    });
    const contents: NativeWebContents = window.webContents;

    let didFinish = false;
    contents.onNavigation((navEvent) => {
      if (navEvent.type !== 'did-finish-load') {
        return;
      }
      didFinish = true;
    });
    contents.loadURL('app://host/index.html');

    await pumpUntil(() => didFinish, 20000);
    expect(didFinish).toBe(true);

    const promise = contents.executeJavaScript("document.getElementById('x').textContent");
    let done = false;
    void promise.finally(() => {
      done = true;
    });
    await pumpUntil(() => done, 10000);
    expect(await promise).toBe('HELLO');

    const fetched = contents.executeJavaScript(
      "Promise.all([fetch('app://host/missing').then((r) => r.status), fetch('app://host/legacy.txt').then((r) => r.text())])",
    );
    let fetchDone = false;
    void fetched.finally(() => {
      fetchDone = true;
    });
    await pumpUntil(() => fetchDone, 10000);
    expect(await fetched).toEqual([404, 'LEGACY']);

    window.close();
    await pump(100);
    app.quit();
    protocol.unhandle('app');
  });
});
