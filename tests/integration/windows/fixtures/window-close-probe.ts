/**
 * Subprocess fixture: a real BrowserWindow loads a page, then closes while the app stays up (the
 * `window-all-closed` listener), so a crash tearing down the live WinCairo view loses CLOSE_OK.
 * A closed window's webContents throws on every read but `isDestroyed()`, as Electron's does.
 */
import { app, BrowserWindow } from '../../../../src/index';

const finish = (line: string, code: number): never => {
  process.stdout.write(`${line}\n`);
  process.exit(code);
};

setTimeout(() => finish('CLOSE_FAIL timeout', 1), 20000);

app.on('window-all-closed', () => {
  // Keep the app running so this measures only the window close.
});

app.whenReady().then(() => {
  const win = new BrowserWindow({ width: 800, height: 600, show: false });
  win.webContents.once('did-finish-load', () => {
    win.close();
    setTimeout(
      () => finish(`CLOSE_OK destroyed=${win.isDestroyed()},${win.webContents.isDestroyed()}`, 0),
      600,
    );
  });
  win.loadURL('data:text/html,<!doctype html><html><body>bye</body></html>');
});
