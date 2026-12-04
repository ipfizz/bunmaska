import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type LogRecord, resetLogger, setLogSink } from '../../../src/common/logger';
import { currentPlatform } from '../../../src/common/platform';
import { ELECTRON_COMPAT_VERSION } from '../../../src/common/version';
import { BrowserWindow } from '../../../src/main/api/browser-window';
import { ipcMain } from '../../../src/main/api/ipc-main';
import { resetBootstrapForTesting } from '../../../src/main/bootstrap';
import { nativeApp, setNativeAppForTesting } from '../../../src/main/native-app';
import { pump, withDeadline } from '../../helpers/pump';
import { requireGtkDisplay } from '../../helpers/require-gtk-display';
import { installSafeAppExit, keepAppAlive } from '../../helpers/safe-app-exit';

// Electron's documented preload, unchanged: require('electron'), the sandbox `process`, a bridge,
// and the IPC tutorial's onUpdateCounter callback. The drop-in contract on every backend CI drives.
const PRELOAD = `const { contextBridge, ipcRenderer, webFrame } = require('electron');
const kinds = (values) => values.map((v) => Object.prototype.toString.call(v).slice(8, -1));
contextBridge.exposeInMainWorld('api', {
  roundTrip: (...values) => ipcRenderer.invoke('e2e:round-trip', ...values),
  failing: () => ipcRenderer.invoke('e2e:failing'),
  run: (code) => webFrame.executeJavaScript(code),
  onCounter: (callback) => ipcRenderer.on('e2e:counter', (_event, value) => callback(value)),
  contextIsolated: process.contextIsolated,
  electron: process.versions.electron,
});
ipcRenderer.on('e2e:push', (event, ...values) => {
  ipcRenderer.send('e2e:pushed', {
    senderIsIpcRenderer: event.sender === ipcRenderer,
    kinds: kinds(values),
    date: values[1].getTime(),
    map: values[2].get('k'),
    bytes: Array.from(values[3]),
    error: [values[4].name, values[4].message],
  });
});
`;

// Page world: wait for the bridge, then send every structured-clone type through main and back.
const PAGE_ROUND_TRIP = `(async () => {
  for (let i = 0; i < 100 && !window.api; i += 1) await new Promise((r) => setTimeout(r, 20));
  const sent = [undefined, new Date(1700000000000), new Map([['k', 1]]), new Uint8Array([1, 2, 3]), new TypeError('bad')];
  const back = await window.api.roundTrip(...sent);
  const failure = await window.api.failing().then(() => 'resolved', (error) => error.message);
  window.pageVar = 42;
  const webFrameWorld = await window.api.run('[typeof __bunmaska, window.pageVar]');
  return {
    contextIsolated: window.api.contextIsolated,
    electron: window.api.electron,
    length: back.length,
    kinds: back.map((v) => Object.prototype.toString.call(v).slice(8, -1)),
    date: back[1].getTime(),
    map: back[2].get('k'),
    bytes: Array.from(back[3]),
    error: [back[4].name, back[4].message],
    failure,
    webFrameWorld,
    pageGlobals: [typeof window.__bunmaska, typeof window.process, typeof window.require],
  };
})()`;

let stopKeepAlive = (): void => undefined;

// A cold WebKitGTK under software-GL Xvfb can take several seconds to load a page.
const DEADLINE_MS = 20000;

if (currentPlatform() === 'macos' || currentPlatform() === 'linux') {
  describe('an Electron-written preload over a real BrowserWindow', () => {
    let dir: string;
    let win: BrowserWindow;
    let received: readonly unknown[] = [];
    const logs: LogRecord[] = [];

    beforeAll(async () => {
      if (currentPlatform() === 'linux') {
        requireGtkDisplay();
      }
      setLogSink((record) => logs.push(record));
      setNativeAppForTesting(undefined);
      resetBootstrapForTesting();
      installSafeAppExit();
      stopKeepAlive = keepAppAlive();
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-electron-preload-'));
      writeFileSync(join(dir, 'preload.js'), PRELOAD);
      writeFileSync(join(dir, 'index.html'), '<!doctype html><html><body>e2e</body></html>');
      ipcMain.handle('e2e:round-trip', (_event, ...values) => {
        received = values;
        return values;
      });
      ipcMain.handle('e2e:failing', () => {
        throw new RangeError('out of range');
      });
      win = new BrowserWindow({
        width: 420,
        height: 320,
        title: 'electron-preload',
        webPreferences: { preload: join(dir, 'preload.js') },
      });
      const loaded = new Promise<void>((resolve) =>
        win.webContents.once('did-finish-load', resolve),
      );
      win.loadFile(join(dir, 'index.html'));
      await withDeadline(loaded, DEADLINE_MS, 'the page load');
    }, 30000);

    afterAll(() => {
      ipcMain.removeHandler('e2e:round-trip');
      ipcMain.removeHandler('e2e:failing');
      win.close();
      stopKeepAlive();
      nativeApp().quit();
      resetLogger();
      rmSync(dir, { recursive: true, force: true });
    });

    test('page -> preload -> main -> page keeps undefined, Date, Map, bytes and Error', async () => {
      const result = await withDeadline(
        win.webContents.executeJavaScript(PAGE_ROUND_TRIP),
        DEADLINE_MS,
        'the page round trip',
      );
      expect(result).toEqual({
        contextIsolated: true,
        electron: ELECTRON_COMPAT_VERSION,
        length: 5,
        kinds: ['Undefined', 'Date', 'Map', 'Uint8Array', 'Error'],
        date: 1700000000000,
        map: 1,
        bytes: [1, 2, 3],
        error: ['TypeError', 'bad'],
        failure: "Error invoking remote method 'e2e:failing': RangeError: out of range",
        webFrameWorld: ['undefined', 42],
        pageGlobals: ['undefined', 'undefined', 'undefined'],
      });
      expect(received).toHaveLength(5);
      expect(received[0]).toBeUndefined();
      expect(received[1]).toBeInstanceOf(Date);
      expect(received[2]).toBeInstanceOf(Map);
      expect(received[3]).toBeInstanceOf(Uint8Array);
      expect(received[4]).toBeInstanceOf(TypeError);
      expect(logs.map((record) => record.message)).toContain(
        "Error occurred in handler for 'e2e:failing':",
      );
    }, 30000);

    test('main -> preload: webContents.send delivers the same types to ipcRenderer.on', async () => {
      const pushed = new Promise<unknown>((resolve) => {
        ipcMain.once('e2e:pushed', (_event, summary) => resolve(summary));
      });
      win.webContents.send(
        'e2e:push',
        undefined,
        new Date(1700000000000),
        new Map([['k', 2]]),
        Buffer.from([4, 5]),
        new RangeError('far'),
      );
      expect(await withDeadline(pushed, DEADLINE_MS, 'the push')).toEqual({
        senderIsIpcRenderer: true,
        kinds: ['Undefined', 'Date', 'Map', 'Uint8Array', 'Error'],
        date: 1700000000000,
        map: 2,
        bytes: [4, 5],
        error: ['RangeError', 'far'],
      });
    }, 30000);

    test('a page callback handed through contextBridge runs when main sends', async () => {
      const counted = (): Promise<unknown> =>
        withDeadline(win.webContents.executeJavaScript('window.counted'), DEADLINE_MS, 'a read');
      await withDeadline(
        win.webContents.executeJavaScript(
          'window.counted = []; window.api.onCounter((value) => window.counted.push(value)); true',
        ),
        DEADLINE_MS,
        'the subscription',
      );
      win.webContents.send('e2e:counter', 1);
      win.webContents.send('e2e:counter', 2);
      let seen = await counted();
      for (let tries = 0; tries < 100 && JSON.stringify(seen) !== '[1,2]'; tries += 1) {
        await pump(50);
        seen = await counted();
      }
      expect(seen).toEqual([1, 2]);
    }, 30000);
  });
}
