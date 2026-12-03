import type { WindowEventType } from '../native';

/** The show state a window's events last reported. */
export type ShowState = { readonly minimized: boolean; readonly maximized: boolean };

/**
 * The events a change of show state emits, in Electron's Windows order (HandleSizeEvent): a
 * minimized window says nothing about maximize, and one that comes back maximized emits
 * `restore`, then `maximize`. `zoomed` is read only while the window is not minimized.
 */
export const showStateEvents = (
  was: ShowState,
  minimized: boolean,
  zoomed: boolean,
): WindowEventType[] => {
  if (minimized) {
    return was.minimized ? [] : ['minimize'];
  }
  if (was.minimized) {
    return zoomed ? ['restore', 'maximize'] : ['restore'];
  }
  if (zoomed !== was.maximized) {
    return [zoomed ? 'maximize' : 'unmaximize'];
  }
  return [];
};
