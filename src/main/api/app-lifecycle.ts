import { makeCancelableEvent } from '../../common/cancelable-event';
import type { App } from './app';

/** Ready and quit state per `App`, kept off the class so its wiring hooks never become members. */
type Lifecycle = {
  ready: boolean;
  quitting: boolean;
  startHook: (() => void) | undefined;
  shutdownHook: (() => void | Promise<void>) | undefined;
  windowCloser: (() => boolean) | undefined;
};

const lifecycles = new WeakMap<App, Lifecycle>();

const lifecycleOf = (app: App): Lifecycle => {
  let state = lifecycles.get(app);
  if (state === undefined) {
    state = {
      ready: false,
      quitting: false,
      startHook: undefined,
      shutdownHook: undefined,
      windowCloser: undefined,
    };
    lifecycles.set(app, state);
  }
  return state;
};

export const isAppReady = (app: App): boolean => lifecycleOf(app).ready;

/** Idempotent; called by the native bootstrap. */
export const markAppReady = (app: App): void => {
  const state = lifecycleOf(app);
  if (state.ready) {
    return;
  }
  state.ready = true;
  // Deferred like Electron's post-first-tick `ready`: a listener added later this
  // tick still fires, and a throwing listener cannot abort the backend's start().
  queueMicrotask(() => app.emit('ready'));
};

/** Runs on the first `whenReady` before ready: the native bootstrap. */
export const setAppStartHook = (app: App, hook: () => void): void => {
  lifecycleOf(app).startHook = hook;
};

export const whenAppReady = (app: App): Promise<void> => {
  const state = lifecycleOf(app);
  if (!state.ready) {
    try {
      state.startHook?.();
    } catch (error) {
      return Promise.reject(error);
    }
  }
  if (state.ready) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    app.once('ready', () => resolve());
  });
};

/** What `quit` runs to close the windows; it returns whether all of them closed. */
export const setAppWindowCloser = (app: App, closer: () => boolean): void => {
  lifecycleOf(app).windowCloser = closer;
};

/** The native teardown run after `quit`; a Promise defers the exit until it settles. */
export const setAppShutdownHook = (app: App, hook: () => void | Promise<void>): void => {
  lifecycleOf(app).shutdownHook = hook;
};

/** Whether a quit is running; `window-all-closed` stays quiet meanwhile. */
export const isAppQuitting = (app: App): boolean => lifecycleOf(app).quitting;

/** Lets a test start over after leaving a quit running. */
export const resetAppQuitting = (app: App): void => {
  lifecycleOf(app).quitting = false;
};

const runQuitEvents = (app: App, state: Lifecycle, exitCode: number): boolean => {
  const beforeQuit = makeCancelableEvent();
  app.emit('before-quit', beforeQuit);
  if (beforeQuit.defaultPrevented || !(state.windowCloser?.() ?? true)) {
    return false;
  }
  const willQuit = makeCancelableEvent();
  app.emit('will-quit', willQuit);
  if (willQuit.defaultPrevented) {
    return false;
  }
  app.emit('quit', makeCancelableEvent(), exitCode);
  return true;
};

/**
 * Electron's quit: `before-quit`, then every window closes (any `close` veto
 * cancels), then `will-quit`, `quit(event, exitCode)`, the native shutdown and
 * the exit. A cancelled or throwing step leaves the app able to quit again.
 */
export const quitApp = (app: App, exitCode: number, exit: (code: number) => void): void => {
  const state = lifecycleOf(app);
  if (state.quitting) {
    return;
  }
  state.quitting = true;
  let proceed = false;
  try {
    proceed = runQuitEvents(app, state, exitCode);
  } finally {
    state.quitting = proceed;
  }
  if (!proceed) {
    return;
  }
  const shutdown = state.shutdownHook?.();
  if (shutdown instanceof Promise) {
    void shutdown.catch(() => undefined).then(() => exit(exitCode));
  } else {
    exit(exitCode);
  }
};
