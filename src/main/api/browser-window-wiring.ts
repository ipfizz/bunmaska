import { makeCancelableEvent } from '../../common/cancelable-event';
import type { NativeNavigationEvent, NativeWindow, WindowEventType } from '../platform/native';
import { app } from './app';
import { setAppWindowCloser } from './app-lifecycle';
import type { BrowserWindow } from './browser-window';
import { installWindowResolver, type PopupTarget } from './menu';
import { installChildWindowOpener } from './window-open';

/** Non-preventable, re-emitted verbatim from the seam. */
const WINDOW_EVENT_TYPES: readonly WindowEventType[] = [
  'focus',
  'blur',
  'show',
  'hide',
  'resize',
  'move',
  'maximize',
  'unmaximize',
  'minimize',
  'restore',
];

/** Re-emits the native window's events on `window`, focus and blur on `app` as well. */
export const forwardWindowEvents = (native: NativeWindow, window: BrowserWindow): void => {
  for (const type of WINDOW_EVENT_TYPES) {
    native.onWindowEvent(type, () => {
      if (window.isDestroyed()) {
        return;
      }
      window.emit(type);
      if (type === 'focus') {
        app.emit('browser-window-focus', makeCancelableEvent(), window);
      } else if (type === 'blur') {
        app.emit('browser-window-blur', makeCancelableEvent(), window);
      }
    });
  }
};

const ERR_ABORTED = -3;

/**
 * Electron's first paint, as near as WebKit tells: a `show: false` page is never painted, so its
 * parsed document (dom-ready) stands in; a load that fails still shows the window, an abort does not.
 */
const isFirstRender = (event: NativeNavigationEvent): boolean =>
  event.type === 'dom-ready' ||
  event.type === 'did-finish-load' ||
  (event.type === 'did-fail-load' && event.errorCode !== ERR_ABORTED);

/** Emits the window's events that follow its page: `ready-to-show`, once. */
export const forwardPageEvents = (native: NativeWindow, window: BrowserWindow): void => {
  let readyToShow = false;
  native.webContents.onNavigation((event) => {
    if (!readyToShow && !window.isDestroyed() && isFirstRender(event)) {
      readyToShow = true;
      window.emit('ready-to-show');
    }
  });
};

/**
 * Hands the windows to `app.quit` and `app.exit`, Menu.popup and window.open, so app.ts,
 * menu.ts and window-open.ts never import browser-window.ts (a cycle).
 */
export const installWindowWiring = (
  Window: typeof BrowserWindow,
  popupTarget: (window: BrowserWindow) => PopupTarget | undefined,
): void => {
  setAppWindowCloser(app, (mode, report) => {
    for (const window of Window.getAllWindows()) {
      // A close or closed listener may already have closed a later window of the snapshot.
      if (window.isDestroyed()) {
        continue;
      }
      try {
        if (mode === 'destroy') {
          window.destroy();
        } else {
          window.close();
        }
      } catch (error) {
        report(error);
      }
    }
    return Window.getAllWindows().length === 0;
  });
  installWindowResolver({
    focused: () => {
      const window = Window.getFocusedWindow();
      return window === null ? undefined : popupTarget(window);
    },
    mostRecent: () => {
      const last = Window.getAllWindows().at(-1);
      return last === undefined ? undefined : popupTarget(last);
    },
    resolve: (window) => (window instanceof Window ? popupTarget(window) : undefined),
    focusedWindow: () => Window.getFocusedWindow() ?? undefined,
  });
  installChildWindowOpener((url, options) => {
    void new Window(options).loadURL(url);
  });
};
