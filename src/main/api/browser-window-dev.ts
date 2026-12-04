import { isSupervisedDevChild, startDevReload } from '../dev-reload';
import {
  type DevPlacement,
  devPlacement,
  makeDevWindowStateWriter,
  readDevState,
  recordDevPreload as recordPreload,
  type Size,
} from '../dev-window-state';
import { app } from './app';
import { resolveAppFile } from './app-environment';
import type { BrowserWindow } from './browser-window';
import { screen } from './screen';

// What `bunmaska dev` adds to windows; all of it is inert without the dev runner's env vars.

let devReloadInstalled = false;

const devStatePath = (): string | undefined => {
  const statePath = process.env['BUNMASKA_DEV_STATE'];
  return statePath === undefined || statePath === '' ? undefined : statePath;
};

/**
 * As a window is constructed under dev: its preload is noted (before it bundles, so a broken one
 * still restarts the app once fixed), and once per process renderer edits start live-reloading.
 */
export const startDevWindow = (
  windows: () => readonly BrowserWindow[],
  preload: string | undefined,
): void => {
  recordDevPreload(preload);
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

/** Editing a preload a window bundled, or what it imports, restarts the app. */
const recordDevPreload = (preload: string | undefined): void => {
  const statePath = devStatePath();
  if (statePath !== undefined && preload !== undefined) {
    recordPreload(statePath, resolveAppFile(preload, app.getAppPath()));
  }
};

/** Window 1's size as the code asks for it, and where it reopens after a supervisor restart. */
export type DevWindow = { readonly requested: Size; readonly placement?: DevPlacement };

export const devPlacementFor = (
  windowId: number,
  requested: Size,
  resizable: boolean,
): DevWindow => {
  const size = { width: requested.width, height: requested.height };
  const placement =
    windowId === 1
      ? devPlacement(readDevState(devStatePath()), size, resizable, () =>
          screen.getAllDisplays().map((d) => d.workArea),
        )
      : undefined;
  return placement === undefined ? { requested: size } : { requested: size, placement };
};

/**
 * Moves window 1 to its {@link devPlacementFor} and saves its bounds after every move and resize,
 * for the next restart. Bounds go through setBounds: getBounds is the frame, not the content.
 */
export const placeDevWindow = (
  window: BrowserWindow,
  { requested, placement }: DevWindow,
): void => {
  if (placement !== undefined && 'bounds' in placement) {
    window.setBounds(placement.bounds);
  } else if (placement !== undefined) {
    window.setPosition(placement.position.x, placement.position.y);
  }
  const statePath = devStatePath();
  if (statePath === undefined || window.id !== 1) {
    return;
  }
  const write = makeDevWindowStateWriter(statePath, () => window.getBounds(), requested);
  window.on('move', write);
  window.on('resize', write);
};
