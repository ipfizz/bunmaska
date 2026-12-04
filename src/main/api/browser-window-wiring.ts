import type { EventEmitter } from 'node:events';
import { makeCancelableEvent } from '../../common/cancelable-event';
import { engineUserAgent } from '../native-app';
import type { NativeNavigationEvent, NativeWindow, WindowEventType } from '../platform/native';
import { app } from './app';
import { isAppQuitting, reportAppError, setAppWindowCloser } from './app-lifecycle';
import type { BrowserWindow } from './browser-window';
import { installWindowResolver, type PopupTarget } from './menu-popup';
import { session } from './session';
import type { WebContents } from './web-contents';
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
      // Electron passes an event object first even where its docs list none; apps call
      // event.preventDefault() in minimize-to-tray handlers.
      window.emit(type, makeCancelableEvent());
      if (type === 'focus') {
        app.emit('browser-window-focus', makeCancelableEvent(), window);
      } else if (type === 'blur') {
        app.emit('browser-window-blur', makeCancelableEvent(), window);
      }
    });
  }
};

/** A new window's web contents: the session's user agent, then app's `web-contents-created`. */
export const announceWebContents = (contents: WebContents): void => {
  // Only an app's own user agent: pinning the engine's would freeze it across WebKit updates.
  const userAgent = session.defaultSession.getUserAgent();
  if (userAgent !== engineUserAgent()) {
    contents.setUserAgent(userAgent);
  }
  app.emit('web-contents-created', makeCancelableEvent(), contents);
};

/** Emits as Electron's native code does: a listener's throw is reported, never thrown to the caller. */
const emitReporting = (target: EventEmitter, name: string, ...args: unknown[]): boolean => {
  try {
    return target.emit(name, ...args);
  } catch (error) {
    reportAppError(app, error);
    return true;
  }
};

/**
 * Electron's close, one policy for every backend: `close` may veto, and a listener that throws
 * vetoes only if it called preventDefault first; once closed, `closed`, the web contents'
 * `destroyed`, then the last-window rule (the app quits unless `window-all-closed` has a
 * listener). `noneLeft` is asked after the listeners, which may open a window.
 */
export const forwardCloseEvents = (
  native: NativeWindow,
  window: BrowserWindow,
  markClosed: () => void,
  noneLeft: () => boolean,
): void => {
  native.onClosed(() => {
    markClosed();
    emitReporting(window, 'closed', makeCancelableEvent());
    emitReporting(window.webContents, 'destroyed', makeCancelableEvent());
    if (noneLeft() && !isAppQuitting(app) && !emitReporting(app, 'window-all-closed')) {
      app.quit();
    }
  });
  // Returning true tells the backend to stay open.
  native.onClose(() => {
    const event = makeCancelableEvent();
    emitReporting(window, 'close', event);
    return event.defaultPrevented;
  });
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

/** Emits the window's events that follow its page: `ready-to-show` once, and the page's title. */
export const forwardPageEvents = (native: NativeWindow, window: BrowserWindow): void => {
  let readyToShow = false;
  native.webContents.onNavigation((event) => {
    if (window.isDestroyed()) {
      return;
    }
    if (!readyToShow && isFirstRender(event)) {
      readyToShow = true;
      window.emit('ready-to-show', makeCancelableEvent());
    }
    if (event.type === 'page-title-updated' && event.title !== '') {
      const titled = makeCancelableEvent();
      window.emit('page-title-updated', titled, event.title, true);
      if (!titled.defaultPrevented && !window.isDestroyed()) {
        window.setTitle(event.title);
      }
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
  installChildWindowOpener((options) => new Window(options));
};
