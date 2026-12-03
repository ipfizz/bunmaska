import { FFIType, JSCallback, type Pointer } from 'bun:ffi';
import { UnsupportedPlatformError } from '../../../common/errors';
import type { SessionBackend } from '../services';
import { withDeadline } from '../deadline';
import { loadOptionalWebKit2, loadWebKit2 } from './webkit2-ffi';
import { appDataStore } from './windows-web-context';

/**
 * Resolve when one async WK removal fires its completion. The JSCallback goes into the
 * caller's `owned`, which the caller closes after ALL its promises settle: never inside the
 * callback (use-after-free), never another call's (a module-global drain once closed a
 * concurrent call's live trampoline).
 */
const runWithCompletion = (
  start: (callback: Pointer) => void,
  owned: JSCallback[],
): Promise<void> =>
  new Promise<void>((resolve) => {
    const callback = new JSCallback(
      () => {
        resolve();
      },
      { args: [FFIType.ptr], returns: FFIType.void },
    );
    const pointer = callback.ptr;
    if (pointer === null) {
      resolve(); // could not allocate the trampoline - treat as completed
      return;
    }
    owned.push(callback);
    start(pointer);
  });

const CLEAR_TIMEOUT_MS = 15_000;

const cookiesUnsupported = (method: string): Promise<never> =>
  Promise.reject(
    new UnsupportedPlatformError(
      `session.cookies.${method} is not supported on Windows: the WinCairo WebKit C API exposes no cookie read/write entry points`,
    ),
  );

export const windowsSessionBackend: SessionBackend = {
  // Every type the engine has a remover for, as the other backends wipe all website data.
  async clearStorageData(): Promise<void> {
    const wk = loadWebKit2().symbols;
    const store = appDataStore() ?? wk.WKWebsiteDataStoreGetDefaultDataStore();
    const cookieStore = wk.WKWebsiteDataStoreGetHTTPCookieStore(store);
    const removers = loadOptionalWebKit2().storageRemovers;
    const removals: Array<(callback: Pointer) => void> = [
      (cb) => wk.WKHTTPCookieStoreDeleteAllCookies(cookieStore, null, cb),
      (cb) => wk.WKWebsiteDataStoreRemoveAllFetchCaches(store, null, cb),
      ...(removers === undefined
        ? []
        : [
            (cb: Pointer) => removers.WKWebsiteDataStoreRemoveLocalStorage(store, null, cb),
            (cb: Pointer) => removers.WKWebsiteDataStoreRemoveAllIndexedDatabases(store, null, cb),
            (cb: Pointer) =>
              removers.WKWebsiteDataStoreRemoveAllServiceWorkerRegistrations(store, null, cb),
            (cb: Pointer) => removers.WKWebsiteDataStoreRemoveNetworkCache(store, null, cb),
          ]),
    ];
    const owned: JSCallback[] = [];
    await withDeadline(
      Promise.all(removals.map((start) => runWithCompletion(start, owned))),
      CLEAR_TIMEOUT_MS,
      'session.clearStorageData',
    );
    // Not on a timeout: a removal still running may yet call its trampoline.
    for (const callback of owned) {
      callback.close();
    }
  },
  getCookies: () => cookiesUnsupported('get'),
  setCookie: () => cookiesUnsupported('set'),
  removeCookie: () => cookiesUnsupported('remove'),
};
