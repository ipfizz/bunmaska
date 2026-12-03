import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { dispatchProtocolRequest, protocol } from '../../../src/main/api/protocol';
import { createMacOSApplication } from '../../../src/main/platform/macos/cocoa-backend';
import type { NativeApplication, NativeWebContents } from '../../../src/main/platform/native';

// A real WKWebView loads app:// pages from protocol.handle, registered before the window.

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const pumpUntil = async (predicate: () => boolean, budgetMs: number): Promise<void> => {
  const step = 20;
  for (let waited = 0; waited < budgetMs && !predicate(); waited += step) {
    await delay(step);
  }
};

const SERVED_HTML = '<html><body><h1 id=x>HELLO</h1></body></html>';

if (currentPlatform() === 'macos') {
  describe('custom app:// scheme over a real WKWebView', () => {
    let app: NativeApplication;
    let contents: NativeWebContents;
    let didFinish = false;

    beforeAll(async () => {
      // Register the scheme BEFORE the window/web view exists.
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

      app = createMacOSApplication();
      app.start();
      const win = app.createWindow({
        width: 400,
        height: 300,
        title: 'protocol',
        show: true,
        protocol: { schemes: ['app'], dispatch: dispatchProtocolRequest },
      });
      contents = win.webContents;
      contents.onNavigation((navEvent) => {
        if (navEvent.type !== 'did-finish-load') {
          return;
        }
        didFinish = true;
      });
      contents.loadURL('app://host/index.html');
      await pumpUntil(() => didFinish, 10000);
    });

    afterAll(() => {
      app.quit();
      protocol.unhandle('app');
    });

    test('the load over the custom scheme finishes', () => {
      expect(didFinish).toBe(true);
    });

    test('the served document URL is the app:// url', () => {
      expect(contents.getURL()).toBe('app://host/index.html');
    });

    test('executeJavaScript reads the served DOM content', async () => {
      const text = await contents.executeJavaScript("document.getElementById('x').textContent");
      expect(text).toBe('HELLO');
    });

    test("the page's fetch sees a Response's status and a { data } answer's body", async () => {
      const seen = await contents.executeJavaScript(
        "Promise.all([fetch('app://host/missing').then((r) => r.status), fetch('app://host/legacy.txt').then((r) => r.text())])",
      );
      expect(seen).toEqual([404, 'LEGACY']);
    });
  });
}
