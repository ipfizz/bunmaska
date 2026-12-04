import { type FFIFunction, FFIType } from 'bun:ffi';
import { dlopen } from '../dlopen';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { BUNDLED_ENGINE_DIRNAME } from '../../../common/engine-store';
import { FFIError } from '../../../common/errors';
import { type EngineResolution, prepareEngineForLoad, resolveEngine } from '../../engine/resolve';
import { libraryAccessor } from '../library-accessor';
import { wstr } from './win32';
import { loadKernel32 } from './win32-ffi';
import { installTerminatingExit } from './windows-exit';

// Opaque `WK*Ref` handles bind as `ptr`; `size_t` is `u64` on x64. Windows ships no system
// WebKit, so a `system` resolution means "no engine" here.

const WEBKIT2_SYMBOLS = {
  // ── Context + configuration ──────────────────────────────────────────────
  WKContextConfigurationCreate: { args: [], returns: FFIType.ptr },
  WKContextCreateWithConfiguration: { args: [FFIType.ptr], returns: FFIType.ptr },
  WKPageConfigurationCreate: { args: [], returns: FFIType.ptr },
  WKPageConfigurationSetContext: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
  WKPageConfigurationSetUserContentController: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  WKPageConfigurationSetPreferences: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
  WKPreferencesCreate: { args: [], returns: FFIType.ptr },
  // (WKPreferencesRef, bool); declared in WKPreferencesRefPrivate.h, still WK_EXPORT.
  WKPreferencesSetFileAccessFromFileURLsAllowed: {
    args: [FFIType.ptr, FFIType.u8],
    returns: FFIType.void,
  },

  // ── View (hosted in an HWND) ─────────────────────────────────────────────
  // WKViewCreate(RECT rect, WKPageConfigurationRef, HWND parent): RECT is 16
  // bytes -> passed by hidden pointer on the Win64 ABI, so `rect` binds as ptr.
  WKViewCreate: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.ptr },
  WKViewGetPage: { args: [FFIType.ptr], returns: FFIType.ptr },
  WKViewGetWindow: { args: [FFIType.ptr], returns: FFIType.u64 },
  WKViewSetIsInWindow: { args: [FFIType.ptr, FFIType.u8], returns: FFIType.void },

  // ── Navigation + history ─────────────────────────────────────────────────
  WKPageLoadURL: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
  WKPageLoadHTMLString: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.void },
  WKPageReload: { args: [FFIType.ptr], returns: FFIType.void },
  WKPageReloadFromOrigin: { args: [FFIType.ptr], returns: FFIType.void },
  WKPageStopLoading: { args: [FFIType.ptr], returns: FFIType.void },
  WKPageGoBack: { args: [FFIType.ptr], returns: FFIType.void },
  WKPageGoForward: { args: [FFIType.ptr], returns: FFIType.void },
  WKPageCanGoBack: { args: [FFIType.ptr], returns: FFIType.bool },
  WKPageCanGoForward: { args: [FFIType.ptr], returns: FFIType.bool },
  WKPageCopyActiveURL: { args: [FFIType.ptr], returns: FFIType.ptr },
  WKPageCopyTitle: { args: [FFIType.ptr], returns: FFIType.ptr },
  // (page, script, void* context, completion(WKTypeRef result, WKErrorRef, void* context)); this
  // build hands a throw back as a NULL result and a NULL error, as it does `undefined`.
  WKPageEvaluateJavaScriptInMainFrame: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  WKPageSetPageZoomFactor: { args: [FFIType.ptr, FFIType.f64], returns: FFIType.void },
  WKPageSetCustomUserAgent: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
  // (page, const WKPageNavigationClientBase*); NULL clears it.
  WKPageSetPageNavigationClient: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },

  // ── Errors (for did-fail-load) ───────────────────────────────────────────
  WKErrorGetErrorCode: { args: [FFIType.ptr], returns: FFIType.i32 },
  WKErrorCopyLocalizedDescription: { args: [FFIType.ptr], returns: FFIType.ptr },

  // ── User content: document-start injection + the renderer->main bridge ────
  WKUserContentControllerCreate: { args: [], returns: FFIType.ptr },
  WKUserContentControllerAddUserScript: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  WKUserContentControllerRemoveAllUserScripts: { args: [FFIType.ptr], returns: FFIType.void },
  // (ucc, WKStringRef name, callback, const void* context); the callback is
  // (WKScriptMessageRef, WKCompletionListenerRef reply, const void* context).
  WKUserContentControllerAddScriptMessageHandler: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  WKUserContentControllerRemoveAllUserMessageHandlers: {
    args: [FFIType.ptr],
    returns: FFIType.void,
  },
  // (WKStringRef source, _WKUserScriptInjectionTime, bool forMainFrameOnly)
  WKUserScriptCreateWithSource: {
    args: [FFIType.ptr, FFIType.i32, FFIType.u8],
    returns: FFIType.ptr,
  },
  WKScriptMessageGetBody: { args: [FFIType.ptr], returns: FFIType.ptr },
  WKScriptMessageGetFrameInfo: { args: [FFIType.ptr], returns: FFIType.ptr },
  WKFrameInfoGetIsMainFrame: { args: [FFIType.ptr], returns: FFIType.bool },
  // (WKCompletionListenerRef, WKTypeRef reply): NULL resolves the page's postMessage promise.
  WKCompletionListenerComplete: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },

  // ── Strings / URLs ───────────────────────────────────────────────────────
  // WKTypeID is uint32_t.
  WKGetTypeID: { args: [FFIType.ptr], returns: FFIType.u32 },
  WKStringGetTypeID: { args: [], returns: FFIType.u32 },
  WKStringCreateWithUTF8CString: { args: [FFIType.cstring], returns: FFIType.ptr },
  WKStringGetMaximumUTF8CStringSize: { args: [FFIType.ptr], returns: FFIType.u64 },
  // NonStrict replaces a lone surrogate; the strict variant returns 0 and drops the whole string.
  WKStringGetUTF8CStringNonStrict: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.u64],
    returns: FFIType.u64,
  },
  WKURLCreateWithUTF8CString: { args: [FFIType.cstring], returns: FFIType.ptr },
  WKURLCopyString: { args: [FFIType.ptr], returns: FFIType.ptr },

  // ── Website data (used by the session backend) ───────────────────────────
  // () -> WKWebsiteDataStoreRef, the process-wide default store.
  WKWebsiteDataStoreGetDefaultDataStore: { args: [], returns: FFIType.ptr },
  // (WKWebsiteDataStoreRef) -> WKHTTPCookieStoreRef
  WKWebsiteDataStoreGetHTTPCookieStore: { args: [FFIType.ptr], returns: FFIType.ptr },
  // (WKHTTPCookieStoreRef, void* context, callback(void* context)) -> void, async.
  WKHTTPCookieStoreDeleteAllCookies: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  // (WKWebsiteDataStoreRef, void* context, callback(void* context)) -> void, async.
  WKWebsiteDataStoreRemoveAllFetchCaches: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },

  // ── Reference counting ───────────────────────────────────────────────────
  WKRelease: { args: [FFIType.ptr], returns: FFIType.void },
} as const;

/** `(HANDLE)-1`, the current-process pseudo-handle. */
const CURRENT_PROCESS = 0xffffffffffffffffn;

/** `_WKUserScriptInjectionTime`: inject before the page's own scripts run. */
export const WK_INJECT_AT_DOCUMENT_START = 0;

/** `<exeDir>/webkit/` if it holds `WebKit2.dll` (from `build --embed-engine`), else `undefined`. */
export const bundledEngineDir = (
  execPath: string,
  exists: (path: string) => boolean,
): string | undefined => {
  const dir = join(dirname(execPath), BUNDLED_ENGINE_DIRNAME);
  return exists(join(dir, 'WebKit2.dll')) ? dir : undefined;
};

/**
 * The engine dir to load (a pin beats a {@link bundledEngineDir}; `undefined` if neither) and the
 * resolver warnings that still apply. A bundled engine is the build's own pin, embedded, so the
 * store not holding that pin is no warning there.
 */
export const windowsEngine = (
  resolution: EngineResolution = resolveEngine(),
  execPath: string = process.execPath,
  exists: (path: string) => boolean = existsSync,
): { readonly dir: string | undefined; readonly warnings: readonly string[] } => {
  if (resolution.mode === 'pinned') {
    return { dir: resolution.libDir, warnings: resolution.warnings };
  }
  const bundled = bundledEngineDir(execPath, exists);
  return { dir: bundled, warnings: bundled === undefined ? resolution.warnings : [] };
};

/** {@link windowsEngine}'s dir. */
export const resolveWindowsEngineDir = (
  resolution: EngineResolution = resolveEngine(),
  execPath: string = process.execPath,
  exists: (path: string) => boolean = existsSync,
): string | undefined => windowsEngine(resolution, execPath, exists).dir;

/** Memoised `WebKit2.dll` symbols; the engine dir goes on the DLL search path for its closure. */
export const loadWebKit2 = libraryAccessor('windows', 'WebKit2', () => {
  const resolution = resolveEngine();
  const { dir, warnings } = windowsEngine(resolution);
  // Links a store pin (so prune keeps it) and prints the warnings a bundled engine leaves.
  prepareEngineForLoad({ ...resolution, warnings: [...warnings] }, (text) =>
    process.stderr.write(text),
  );
  if (dir === undefined) {
    const detail = warnings.join('; ');
    throw new FFIError(
      `no WinCairo WebKit engine for this app${detail.length > 0 ? ` (${detail})` : ''}: ` +
        '`bunmaska engine available` lists them, `bunmaska engine install <id>` installs one and ' +
        '`bunmaska engine use <id>` pins it; a built app ships one with engine.embed: true',
    );
  }
  loadKernel32().symbols.SetDllDirectoryW(wstr(dir));
  const library = dlopen(`${dir}\\WebKit2.dll`, WEBKIT2_SYMBOLS);
  // From the first engine load on, a session-only app included, every exit is a kill (D043).
  installTerminatingExit((code) =>
    loadKernel32().symbols.TerminateProcess(CURRENT_PROCESS, code >>> 0),
  );
  return library;
});

/** `(WKWebsiteDataStoreConfigurationRef, WKStringRef path) -> void`. */
const SET_PATH = { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void } as const;
/** `(WKWebsiteDataStoreRef, void* context, void (*done)(void* context)) -> void`, async. */
const REMOVE_DATA = {
  args: [FFIType.ptr, FFIType.ptr, FFIType.ptr],
  returns: FFIType.void,
} as const;

/**
 * Symbols added without a Windows machine to try them on, each group bound apart: in
 * {@link loadWebKit2}'s table a symbol this build lacks fails the whole engine, here only its
 * feature (`undefined`), which then keeps its earlier behaviour.
 */
export const loadOptionalWebKit2 = libraryAccessor('windows', 'WebKit2 (optional)', () => {
  loadWebKit2();
  const path = `${resolveWindowsEngineDir()}\\WebKit2.dll`;
  const bind = <Fns extends Record<string, FFIFunction>>(symbols: Fns) => {
    try {
      return dlopen(path, symbols).symbols;
    } catch {
      return undefined;
    }
  };
  return {
    committedUrl: bind({ WKPageCopyCommittedURL: { args: [FFIType.ptr], returns: FFIType.ptr } }),
    errorDetail: bind({
      WKErrorCopyDomain: { args: [FFIType.ptr], returns: FFIType.ptr },
      WKErrorCopyFailingURL: { args: [FFIType.ptr], returns: FFIType.ptr },
    }),
    // (page, const WKPageStateClientBase*); NULL clears it.
    pageState: bind({
      WKPageSetPageStateClient: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
    }),
    // Native page-world evaluation (windows-evaluate.ts), which a page's CSP never governs.
    evaluate: bind({
      // (page, script, WKDictionaryRef arguments, WKFrameInfoRef frame, context, completion); NULL
      // arguments would run the script as a program, not as an async function body.
      WKPageCallAsyncJavaScript: {
        args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr],
        returns: FFIType.void,
      },
      // (const WKStringRef* keys, const WKTypeRef* values, size_t count)
      WKDictionaryCreate: { args: [FFIType.ptr, FFIType.ptr, FFIType.u64], returns: FFIType.ptr },
      WKDoubleGetTypeID: { args: [], returns: FFIType.u32 },
      WKDoubleGetValue: { args: [FFIType.ptr], returns: FFIType.f64 },
      WKBooleanGetTypeID: { args: [], returns: FFIType.u32 },
      WKBooleanGetValue: { args: [FFIType.ptr], returns: FFIType.bool },
      WKUInt64GetTypeID: { args: [], returns: FFIType.u32 },
      WKUInt64GetValue: { args: [FFIType.ptr], returns: FFIType.u64 },
      WKArrayGetTypeID: { args: [], returns: FFIType.u32 },
      WKArrayGetSize: { args: [FFIType.ptr], returns: FFIType.u64 },
      WKArrayGetItemAtIndex: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.ptr },
      WKDictionaryGetTypeID: { args: [], returns: FFIType.u32 },
      // (dictionary) -> WKArrayRef of its WKString keys, +1.
      WKDictionaryCopyKeys: { args: [FFIType.ptr], returns: FFIType.ptr },
      WKDictionaryGetItemForKey: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    }),
    // The app's own data store (windows-web-context.ts).
    dataStore: bind({
      WKWebsiteDataStoreConfigurationCreate: { args: [], returns: FFIType.ptr },
      WKWebsiteDataStoreConfigurationSetGeneralStorageDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetLocalStorageDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetIndexedDBDatabaseDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetNetworkCacheDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetCacheStorageDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetServiceWorkerRegistrationDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetMediaKeysStorageDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetWebSQLDatabaseDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetResourceLoadStatisticsDirectory: SET_PATH,
      WKWebsiteDataStoreConfigurationSetCookieStorageFile: SET_PATH,
      WKWebsiteDataStoreCreateWithConfiguration: { args: [FFIType.ptr], returns: FFIType.ptr },
      WKPageConfigurationSetWebsiteDataStore: {
        args: [FFIType.ptr, FFIType.ptr],
        returns: FFIType.void,
      },
    }),
    // The rest of session.clearStorageData's wipe (windows-session.ts).
    storageRemovers: bind({
      WKWebsiteDataStoreRemoveLocalStorage: REMOVE_DATA,
      WKWebsiteDataStoreRemoveAllIndexedDatabases: REMOVE_DATA,
      WKWebsiteDataStoreRemoveAllServiceWorkerRegistrations: REMOVE_DATA,
      WKWebsiteDataStoreRemoveNetworkCache: REMOVE_DATA,
    }),
    // (page, double): the page's device pixel ratio, which follows the window's monitor.
    backingScale: bind({
      WKPageSetCustomBackingScaleFactor: {
        args: [FFIType.ptr, FFIType.f64],
        returns: FFIType.void,
      },
    }),
    // (page, const WKPageUIClientBase*), NULL clears it; the rest read a window.open's URL.
    uiClient: bind({
      WKPageSetPageUIClient: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.void },
      WKNavigationActionCopyRequest: { args: [FFIType.ptr], returns: FFIType.ptr },
      WKURLRequestCopyURL: { args: [FFIType.ptr], returns: FFIType.ptr },
      WKRetain: { args: [FFIType.ptr], returns: FFIType.ptr },
    }),
  };
});
