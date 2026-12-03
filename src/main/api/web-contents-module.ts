import { BrowserWindow } from './browser-window';
import type { WebContents } from './web-contents';

const allWebContents = (): WebContents[] =>
  BrowserWindow.getAllWindows().map((window) => window.webContents);

/** Electron's `webContents` module: every web contents belongs to an open BrowserWindow. */
export const webContents = {
  /** In window creation order. */
  getAllWebContents: allWebContents,
  getFocusedWebContents: (): WebContents | null =>
    BrowserWindow.getFocusedWindow()?.webContents ?? null,
  fromId: (id: number): WebContents | undefined =>
    allWebContents().find((contents) => contents.id === id),
};
