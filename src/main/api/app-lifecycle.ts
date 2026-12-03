import { makeCancelableEvent } from '../../common/cancelable-event';
import { reportCallbackError } from '../../common/report-error';
import type { App } from './app';

/** Closes (`quit`: a `close` veto keeps the window) or destroys (`exit`) every window. */
export type WindowCloser = (mode: 'close' | 'destroy', report: (error: unknown) => void) => boolean;

/** Ready and quit state per `App`, kept off the class so its wiring hooks never become members. */
type Lifecycle = {
  ready: boolean;
  /** The one promise every early `whenReady` shares. */
  readyPromise: Promise<void> | undefined;
  resolveReady: (() => void) | undefined;
  quitting: boolean;
  exiting: boolean;
  startHook: (() => void) | undefined;
  shutdownHook: (() => void | Promise<void>) | undefined;
  windowCloser: WindowCloser | undefined;
  report: (error: unknown) => void;
};

const lifecycles = new WeakMap<App, Lifecycle>();

const lifecycleOf = (app: App): Lifecycle => {
  let state = lifecycles.get(app);
  if (state === undefined) {
    state = {
      ready: false,
      readyPromise: undefined,
      resolveReady: undefined,
      quitting: false,
      exiting: false,
      startHook: undefined,
      shutdownHook: undefined,
      windowCloser: undefined,
      report: reportCallbackError,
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
  queueMicrotask(() => {
    state.resolveReady?.();
    app.emit('ready');
  });
};

/** Runs on the first `whenReady` before ready: the native bootstrap. */
export const setAppStartHook = (app: App, hook: () => void): void => {
  lifecycleOf(app).startHook = hook;
};

export const whenAppReady = (app: App): Promise<void> => {
  const state = lifecycleOf(app);
  if (state.ready) {
    return Promise.resolve();
  }
  state.readyPromise ??= new Promise<void>((resolve, reject) => {
    state.resolveReady = resolve;
    // On a timer like a bare `ready` listener's start, so `setName` or `setPath` later in
    // this tick reach the default menu and the engine profile.
    setTimeout(() => {
      if (state.ready) {
        return;
      }
      try {
        state.startHook?.();
      } catch (error) {
        state.readyPromise = undefined;
        reject(error);
      }
    }, 0);
  });
  return state.readyPromise;
};

/** What `quit` and `exit` run on the windows; it returns whether all of them closed. */
export const setAppWindowCloser = (app: App, closer: WindowCloser): void => {
  lifecycleOf(app).windowCloser = closer;
};

/** Where a throwing quit listener's error goes; the default rethrows it on a clean stack. */
export const setAppErrorReporter = (app: App, report: (error: unknown) => void): void => {
  lifecycleOf(app).report = report;
};

/** Reports a throw from a listener Electron calls from native code, as quit listeners' are. */
export const reportAppError = (app: App, error: unknown): void => {
  lifecycleOf(app).report(error);
};

/** The native teardown run after `quit`; a Promise defers the exit until it settles. */
export const setAppShutdownHook = (app: App, hook: () => void | Promise<void>): void => {
  lifecycleOf(app).shutdownHook = hook;
};

/** Whether a quit is running; `window-all-closed` stays quiet meanwhile. */
export const isAppQuitting = (app: App): boolean => lifecycleOf(app).quitting;

/** Lets a test start over after leaving a quit or exit running. */
export const resetAppQuitting = (app: App): void => {
  const state = lifecycleOf(app);
  state.quitting = false;
  state.exiting = false;
};

/** Electron emits these from native code: a throwing listener is reported and the rest still run. */
const emitReporting = (app: App, state: Lifecycle, name: string, ...args: unknown[]): void => {
  for (const listener of app.rawListeners(name)) {
    try {
      (listener as (...values: unknown[]) => void).apply(app, args);
    } catch (error) {
      state.report(error);
    }
  }
};

/** `false` when a step cancels; a listener's `app.exit()` ends the quit in its own way. */
const runQuitEvents = (app: App, state: Lifecycle, exitCode: number): boolean => {
  const beforeQuit = makeCancelableEvent();
  emitReporting(app, state, 'before-quit', beforeQuit);
  if (
    state.exiting ||
    beforeQuit.defaultPrevented ||
    !(state.windowCloser?.('close', state.report) ?? true)
  ) {
    return false;
  }
  const willQuit = makeCancelableEvent();
  emitReporting(app, state, 'will-quit', willQuit);
  if (state.exiting || willQuit.defaultPrevented) {
    return false;
  }
  emitReporting(app, state, 'quit', makeCancelableEvent(), exitCode);
  return !state.exiting;
};

/** The native teardown, then the exit; a teardown that throws or rejects still exits. */
const shutdownThenExit = (
  state: Lifecycle,
  exitCode: number,
  exit: (code: number) => void,
): void => {
  let shutdown: unknown;
  try {
    shutdown = state.shutdownHook?.();
  } catch (error) {
    state.report(error);
  }
  if (shutdown instanceof Promise) {
    void shutdown.catch(() => undefined).then(() => exit(exitCode));
  } else {
    exit(exitCode);
  }
};

/**
 * Electron's quit: `before-quit`, then every window closes (any `close` veto
 * cancels), then `will-quit`, `quit(event, exitCode)`, the native shutdown and
 * the exit. A cancelled quit leaves the app able to quit again.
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
    state.quitting = proceed || state.exiting;
  }
  if (proceed) {
    shutdownThenExit(state, exitCode, exit);
  }
};

/** Electron's exit: every window is destroyed (`closed`, never `close`), then `quit` and the exit. */
export const exitApp = (app: App, exitCode: number, exit: (code: number) => void): void => {
  const state = lifecycleOf(app);
  if (state.exiting) {
    return;
  }
  state.exiting = true;
  // Keeps `window-all-closed` quiet while the windows go.
  state.quitting = true;
  state.windowCloser?.('destroy', state.report);
  emitReporting(app, state, 'quit', makeCancelableEvent(), exitCode);
  shutdownThenExit(state, exitCode, exit);
};
