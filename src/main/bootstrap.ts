import { makeCancelableEvent } from '../common/cancelable-event';
import { createLogger } from '../common/logger';
import { currentPlatform } from '../common/platform';
import { BunmaskaError } from '../common/errors';
import { bunVersionProblem, ELECTRON_COMPAT_VERSION } from '../common/version';
import { app } from './api/app';
import { electronArgv } from './api/app-environment';
import { installProcessInfo } from './api/process-info';
import { markAppReady, setAppShutdownHook, setAppStartHook } from './api/app-lifecycle';
import { dialog } from './api/dialog';
import { installDefaultApplicationMenu } from './api/menu';
import { startNativeThemeObserving } from './api/native-theme';
import { startPowerMonitorObserving } from './api/power-monitor';
import { startScreenObserving } from './api/screen';
import { nativeApp } from './native-app';

// Wires `app` to the native backend; separate from `app` and `BrowserWindow` to avoid an import cycle.

let started = false;

const log = createLogger('main');

/** Electron's default: an uncaught exception is reported, never fatal, unless the app handles it. @internal */
export const reportUncaughtException = (error: unknown): void => {
  if (process.listeners('uncaughtException').some((l) => l !== reportUncaughtException)) {
    return;
  }
  log.error('uncaught exception', error);
  dialog.showErrorBox(
    'A JavaScript error occurred in the main process',
    `Uncaught Exception:\n${error instanceof Error ? (error.stack ?? String(error)) : String(error)}`,
  );
};

/**
 * Electron reports a rejection nobody handled and keeps running; Bun would end the process, so a
 * stray rejected promise would crash an app that ran fine on Electron. @internal
 */
export const reportUnhandledRejection = (reason: unknown): void => {
  if (process.listeners('unhandledRejection').some((l) => l !== reportUnhandledRejection)) {
    return;
  }
  log.error('Unhandled promise rejection', reason);
};

/** Chromium's shutdown signals, which Electron turns into a graceful quit (POSIX only). */
const SHUTDOWN_SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;

const offShutdownSignals = (): void => {
  for (const signal of SHUTDOWN_SIGNALS) {
    process.off(signal, quitOnShutdownSignal);
  }
};

/**
 * As Electron: the first shutdown signal runs `app.quit()`, so `before-quit` and `will-quit` can
 * save state; with the handlers gone, the next signal ends the process. @internal
 */
export const quitOnShutdownSignal = (): void => {
  offShutdownSignals();
  app.quit();
};

export const ensureNativeStarted = (): void => {
  if (started) {
    return;
  }
  started = true;
  if (currentPlatform() !== 'windows') {
    for (const signal of SHUTDOWN_SIGNALS) {
      process.on(signal, quitOnShutdownSignal);
    }
  }
  if (!process.listeners('uncaughtException').includes(reportUncaughtException)) {
    process.on('uncaughtException', reportUncaughtException);
  }
  if (!process.listeners('unhandledRejection').includes(reportUnhandledRejection)) {
    process.on('unhandledRejection', reportUnhandledRejection);
  }
  const native = nativeApp();
  native.onReady(() => {
    // Cmd+C/V/X/A/Z reach the web view only through the app menu's Edit items.
    if (currentPlatform() === 'macos') {
      installDefaultApplicationMenu();
    }
    markAppReady(app);
    // Observers attach native hooks, which need NSApp / GTK initialised first. One failing
    // observer must not abort start() after markAppReady, nor stop the others.
    for (const [name, start] of [
      ['nativeTheme', startNativeThemeObserving],
      ['powerMonitor', startPowerMonitorObserving],
      ['screen', startScreenObserving],
    ] as const) {
      try {
        start();
      } catch (error) {
        log.error(`${name} observer failed to start`, error);
      }
    }
  });
  native.onActivate?.((hasVisibleWindows) => {
    app.emit('activate', makeCancelableEvent(), hasVisibleWindows);
  });
  native.onOpenUrl?.((url) => {
    app.emit('open-url', makeCancelableEvent(), url);
  });
  native.onOpenFile?.((path) => {
    app.emit('open-file', makeCancelableEvent(), path);
  });
  // Deferred: the JS quit must not run inside AppKit's -terminate: call.
  native.onQuitRequest?.(() => {
    setTimeout(() => app.quit(), 0);
  });
  native.setUserDataPath?.(app.getPath('userData'));
  try {
    native.start();
  } catch (error) {
    started = false;
    throw error;
  }
};

/** @internal */
export const resetBootstrapForTesting = (): void => {
  started = false;
  process.off('unhandledRejection', reportUnhandledRejection);
  offShutdownSignals();
};

/** The `process` fields {@link applyElectronProcess} reads and sets. */
type ElectronProcess = {
  readonly argv: string[];
  readonly execPath: string;
  readonly versions: Record<string, string | undefined>;
  type?: string;
  resourcesPath?: string;
  defaultApp?: boolean;
};

/** Electron's main-process `process`; `resourcesPath` is where the app's own files are. @internal */
export const applyElectronProcess = (
  proc: ElectronProcess,
  appPath: string,
  isPackaged: boolean,
): void => {
  proc.type = 'browser';
  proc.versions['electron'] = ELECTRON_COMPAT_VERSION;
  installProcessInfo(proc as unknown as Record<string, unknown>);
  proc.resourcesPath = appPath;
  if (!isPackaged) {
    proc.defaultApp = true;
  }
  proc.argv.splice(0, proc.argv.length, ...electronArgv(proc.argv, proc.execPath));
};

// An older Bun than package.json's engines would fail later and obscurely (a blank React window).
const tooOldBun = bunVersionProblem();
if (tooOldBun !== undefined) {
  throw new BunmaskaError(tooOldBun, { code: 'ERR_BUN_VERSION' });
}
// At import, so app code (which imports bunmaska first) sees Electron's process from its first line.
applyElectronProcess(process, app.getAppPath(), app.isPackaged);
setAppStartHook(app, ensureNativeStarted);
// Electron starts on its own, so a bare `app.on('ready', ...)` must not let the process
// exit; the timer keeps code later in this tick ahead of the start, as in Electron.
app.on('newListener', (event: string | symbol) => {
  if (event === 'ready' && !started) {
    setTimeout(ensureNativeStarted, 0);
  }
});
// Runs only once every quit veto passed, so a cancelled quit keeps the run loop pumping.
setAppShutdownHook(app, () => nativeApp().quit());
