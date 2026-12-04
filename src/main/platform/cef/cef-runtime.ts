import { FFIType, ptr } from 'bun:ffi';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BunmaskaError } from '../../../common/errors';
import { cstr } from '../cstr';
import type { Handle } from '../macos/objc';
import { uiCallback } from './cef-callback';
import { sharedClient } from './cef-client';
import {
  APP,
  allocImmortal,
  BROWSER_PROCESS_HANDLER,
  BROWSER_SETTINGS,
  CEF_API_VERSION,
  COOKIE_MANAGER,
  HOST,
  callMethod,
  cefLibrary,
  cefString,
  LOG_SEVERITY_ERROR,
  PREFERENCE_MANAGER,
  RUNTIME_STYLE_ALLOY,
  readCefString,
  release,
  SETTINGS,
  SIZE,
  STATE_ENABLED,
  setPtr,
  toAddress,
  VALUE,
  WINDOW_INFO,
  writeCefString,
} from './cef-ffi';
import { cefGlue } from './cef-glue';
import { appendChromiumSwitches } from './cef-switches';

/** Where a CEF engine keeps its framework and generic helper apps (the engine's `lib/`). */
export const cefFrameworkPath = (libDir: string): string =>
  join(libDir, 'Chromium Embedded Framework.framework');
export const cefLibraryPath = (libDir: string): string =>
  join(cefFrameworkPath(libDir), 'Chromium Embedded Framework');
export const cefHelperPath = (libDir: string): string =>
  join(libDir, 'bunmaska Helper.app', 'Contents', 'MacOS', 'bunmaska Helper');

/**
 * An unbundled process (`bun main.ts`) has no main bundle, and Chromium derives
 * the Mach rendezvous service name from it in the parent AND (via
 * `--main-bundle-path`) in every helper; without one they never meet. A packaged
 * .app already is one. The stub lives in a private per-process dir: helpers read it
 * whenever they spawn, so a shared one rewritten by another launch can be caught empty.
 */
export const mainBundlePath = (): string => {
  if (process.execPath.includes('.app/Contents/MacOS/')) {
    return '';
  }
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-cef-'));
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  const bundle = join(dir, 'DevHost.app');
  mkdirSync(join(bundle, 'Contents'), { recursive: true });
  writeFileSync(
    join(bundle, 'Contents', 'Info.plist'),
    `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>org.bunmaska.devhost</string>
<key>CFBundleName</key><string>bunmaska</string>
<key>CFBundlePackageType</key><string>APPL</string>
</dict></plist>
`,
  );
  return bundle;
};

/** Set a Local State preference. UI thread, after the context is initialized. */
const setGlobalPreference = (name: string, value: string): void => {
  const lib = cefLibrary().symbols;
  const keep: unknown[] = [];
  const cefValue = toAddress(lib.cef_value_create());
  callMethod(cefValue, VALUE.setString, [FFIType.ptr], FFIType.i32, cefString(value, keep));
  const manager = toAddress(lib.cef_preference_manager_get_global());
  const error = Buffer.alloc(24);
  // set_preference takes over our reference to the value.
  callMethod(
    manager,
    PREFERENCE_MANAGER.setPreference,
    [FFIType.ptr, FFIType.ptr, FFIType.ptr],
    FFIType.i32,
    cefString(name, keep),
    cefValue,
    ptr(error),
  );
  release(manager);
};

export type CefInitOptions = {
  /** The CEF engine's `lib/` (framework + helper apps). */
  readonly libDir: string;
  /** The app's `userData`; Chromium's profile lives in {@link cefProfilePath} inside it. */
  readonly userDataPath: string;
};

/**
 * Chromium's profile dir, never `userData` itself: its process-singleton files are named
 * SingletonLock/SingletonSocket, like requestSingleInstanceLock's, and sharing the names
 * stalls cef_initialize ~20s on our socket, then Chromium takes over our lock.
 */
export const cefProfilePath = (userDataPath: string): string => join(userDataPath, 'Blink');

/**
 * `cef_initialize` with the external message pump: CEF asks for work through
 * the glue's scheduler, which wakes the adaptive pump that calls
 * {@link doCefWork}. The UI thread is therefore the Bun main thread.
 */
export const initializeCef = (options: CefInitOptions): void => {
  const lib = cefLibrary();
  const glue = cefGlue();
  const profile = cefProfilePath(options.userDataPath);
  // NULL = this CEF build lacks the API version; every CEF call after it is a FATAL abort.
  if (toAddress(lib.symbols.cef_api_hash(CEF_API_VERSION, 0)) === 0) {
    throw new BunmaskaError(
      `Blink engine: this CEF build does not support API ${CEF_API_VERSION}; install a CEF ${CEF_API_VERSION / 100} engine`,
      { code: 'ERR_BLINK_INIT' },
    );
  }

  let contextInitialized = false;
  const P = FFIType.ptr;
  const handler = allocImmortal(SIZE.browserProcessHandler);
  glue.initBase(handler.at, SIZE.browserProcessHandler);
  setPtr(
    handler.buf,
    BROWSER_PROCESS_HANDLER.onContextInitialized,
    uiCallback('on_context_initialized', [P], FFIType.void, () => {
      contextInitialized = true;
      // Chrome's default "automatic" secure DNS upgrades lookups to the system resolver's
      // DoH endpoint and probes it; plain system DNS like any other app instead.
      setGlobalPreference('dns_over_https.mode', 'off');
      return undefined;
    }),
  );
  setPtr(handler.buf, BROWSER_PROCESS_HANDLER.onScheduleMessagePumpWork, glue.scheduleFn());
  // Another process launched on this profile: unhandled (0 or NULL), Chrome opens its own
  // tabbed browser window here, outside every bunmaska policy, so even a throw answers 1.
  setPtr(
    handler.buf,
    BROWSER_PROCESS_HANDLER.onAlreadyRunningAppRelaunch,
    uiCallback(
      'on_already_running_app_relaunch',
      [P, P, P],
      FFIType.i32,
      (_self, commandLine) => {
        release(commandLine);
        return 1;
      },
      1,
    ),
  );
  const onCommandLine = uiCallback(
    'on_before_command_line_processing',
    [P, P, P],
    FFIType.void,
    (_self, processType, commandLine) => {
      try {
        if (readCefString(processType) === '') {
          appendChromiumSwitches(commandLine, profile);
        }
      } finally {
        release(commandLine);
      }
      return undefined;
    },
  );
  const app = allocImmortal(SIZE.app + 8);
  glue.initBase(app.at, SIZE.app);
  setPtr(app.buf, APP.onBeforeCommandLineProcessing, onCommandLine);
  setPtr(app.buf, APP.getBrowserProcessHandler, glue.slotGetter(0));
  setPtr(app.buf, SIZE.app, handler.at);

  const keep: unknown[] = [];
  const argv0 = cstr('bunmaska');
  const argv = Buffer.alloc(8);
  setPtr(argv, 0, ptr(argv0));
  const mainArgs = Buffer.alloc(SIZE.mainArgs);
  mainArgs.writeInt32LE(1, 0);
  setPtr(mainArgs, 8, ptr(argv));

  mkdirSync(profile, { recursive: true });
  const settings = Buffer.alloc(SIZE.settings);
  setPtr(settings, 0, SIZE.settings);
  settings.writeInt32LE(1, SETTINGS.noSandbox);
  writeCefString(settings, SETTINGS.browserSubprocessPath, cefHelperPath(options.libDir), keep);
  writeCefString(settings, SETTINGS.frameworkDirPath, cefFrameworkPath(options.libDir), keep);
  writeCefString(settings, SETTINGS.mainBundlePath, mainBundlePath(), keep);
  settings.writeInt32LE(1, SETTINGS.externalMessagePump);
  writeCefString(settings, SETTINGS.rootCachePath, profile, keep);
  writeCefString(settings, SETTINGS.cachePath, profile, keep);
  settings.writeInt32LE(LOG_SEVERITY_ERROR, SETTINGS.logSeverity);
  glue.pumpInit();
  if (lib.symbols.cef_initialize(ptr(mainArgs), ptr(settings), app.at, null) !== 1) {
    throw blinkInitError(lib.symbols.cef_get_exit_code());
  }
  if (!contextInitialized) {
    throw blinkInitError(0);
  }
};

/** `CEF_RESULT_CODE_NORMAL_EXIT_PROCESS_NOTIFIED`: CEF handed this launch to the running one. */
const PROCESS_NOTIFIED = 24;

/** Why cef_initialize gave up, from `cef_get_exit_code`, the only CEF call allowed after it. */
export const blinkInitError = (exitCode: number): BunmaskaError =>
  exitCode === PROCESS_NOTIFIED
    ? new BunmaskaError(
        'Blink engine: another instance of this app runs on the same userData, and a Blink app runs one instance per userData',
        { code: 'ERR_BLINK_ALREADY_RUNNING' },
      )
    : new BunmaskaError(`Blink engine: cef_initialize failed (exit code ${exitCode})`, {
        code: 'ERR_BLINK_INIT',
      });

/** Run the work CEF scheduled; called on every pump tick. */
export const doCefWork = (): void => {
  cefLibrary().symbols.cef_do_message_loop_work();
};

/** Ask Chromium to write its cookie store to disk now (async, fire-and-forget). */
export const flushCookies = (): void => {
  const manager = toAddress(cefLibrary().symbols.cef_cookie_manager_get_global_manager(null));
  if (manager !== 0) {
    callMethod(manager, COOKIE_MANAGER.flushStore, [FFIType.ptr], FFIType.i32, null);
    release(manager);
  }
};

/**
 * A windowed Alloy-style browser as a child of `parentView` (an NSView), starting
 * on about:blank so the DevTools session can be armed before the app's first load.
 */
export const createCefBrowser = (parentView: Handle, width: number, height: number): number => {
  const keep: unknown[] = [];
  const windowInfo = Buffer.alloc(SIZE.windowInfo);
  setPtr(windowInfo, 0, SIZE.windowInfo);
  windowInfo.writeInt32LE(width, WINDOW_INFO.bounds + 8);
  windowInfo.writeInt32LE(height, WINDOW_INFO.bounds + 12);
  setPtr(windowInfo, WINDOW_INFO.parentView, parentView);
  windowInfo.writeInt32LE(RUNTIME_STYLE_ALLOY, WINDOW_INFO.runtimeStyle);
  const browserSettings = Buffer.alloc(SIZE.browserSettings);
  setPtr(browserSettings, 0, SIZE.browserSettings);
  // Electron's allow_scripts_to_close_windows: the page's window.close() works after it navigated.
  browserSettings.writeInt32LE(STATE_ENABLED, BROWSER_SETTINGS.javascriptCloseWindows);
  const url = Buffer.alloc(24);
  writeCefString(url, 0, 'about:blank', keep);
  const browser = toAddress(
    cefLibrary().symbols.cef_browser_host_create_browser_sync(
      ptr(windowInfo),
      sharedClient(),
      ptr(url),
      ptr(browserSettings),
      null,
      null,
    ),
  );
  if (browser === 0) {
    throw new BunmaskaError('Blink engine: CEF refused to create a browser', {
      code: 'ERR_BLINK_BROWSER',
    });
  }
  return browser;
};

/** DevTools for the browser at `host`, in a window of CEF's own. */
export const showDevTools = (host: number): void => {
  const windowInfo = Buffer.alloc(SIZE.windowInfo);
  setPtr(windowInfo, 0, SIZE.windowInfo);
  const settings = Buffer.alloc(SIZE.browserSettings);
  setPtr(settings, 0, SIZE.browserSettings);
  callMethod(
    host,
    HOST.showDevTools,
    [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
    FFIType.void,
    ptr(windowInfo),
    sharedClient(),
    ptr(settings),
    null,
  );
};
