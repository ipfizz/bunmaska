import { isSupervisedDevChild, startDevReload } from '../dev-reload';
import { makeDevWindowStateWriter, restoreDevBounds } from '../dev-window-state';
import type { Rect } from '../platform/native';
import { app } from './app';
import type { BrowserWindow } from './browser-window';
import { screen } from './screen';

// What `bunmaska dev` adds to windows; all of it is inert without the dev runner's env vars.

let devReloadInstalled = false;

/** Once, in dev, so a renderer change live-reloads every window instead of restarting. */
export const installDevReload = (windows: () => readonly BrowserWindow[]): void => {
  // Anyone else's stdin may end at once (a relaunch gets /dev/null), quitting the app as it opens.
  if (!isSupervisedDevChild() || devReloadInstalled) {
    return;
  }
  devReloadInstalled = true;
  startDevReload(
    () => {
      for (const window of windows()) {
        window.webContents.reload();
      }
    },
    () => app.quit(),
  );
};

/** A supervisor restart is a fresh process, so window 1 reopens at its last bounds. */
export const restoredDevBounds = (windowId: number): Rect | undefined =>
  windowId === 1
    ? restoreDevBounds(process.env['BUNMASKA_DEV_STATE'], () =>
        screen.getAllDisplays().map((d) => d.workArea),
      )
    : undefined;

/**
 * Moves window 1 to its {@link restoredDevBounds} and saves its bounds after every move and
 * resize, for the next restart.
 */
export const placeDevWindow = (window: BrowserWindow, restored: Rect | undefined): void => {
  if (restored !== undefined) {
    window.setPosition(restored.x, restored.y);
  }
  const statePath = process.env['BUNMASKA_DEV_STATE'];
  if (statePath === undefined || statePath === '' || window.id !== 1) {
    return;
  }
  const write = makeDevWindowStateWriter(statePath, () => window.getBounds());
  window.on('move', write);
  window.on('resize', write);
};
