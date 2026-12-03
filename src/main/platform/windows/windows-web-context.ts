import type { Pointer } from 'bun:ffi';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { FFIError } from '../../../common/errors';
import { createLogger } from '../../../common/logger';
import { wkRelease, wkString } from './webkit-string';
import { loadOptionalWebKit2, loadWebKit2 } from './webkit2-ffi';

// What every view shares: one process pool and the app's website data store, never freed.

const log = createLogger('windows-web-context');

type DataStoreApi = NonNullable<ReturnType<typeof loadOptionalWebKit2>['dataStore']>;

type PathSetter = Exclude<
  keyof DataStoreApi,
  | 'WKWebsiteDataStoreConfigurationCreate'
  | 'WKWebsiteDataStoreCreateWithConfiguration'
  | 'WKPageConfigurationSetWebsiteDataStore'
>;

/** Each kind of web data in its own folder under `<userData>\WebKit`. */
const FOLDERS: ReadonlyArray<readonly [setter: PathSetter, folder: string]> = [
  ['WKWebsiteDataStoreConfigurationSetGeneralStorageDirectory', 'Storage'],
  ['WKWebsiteDataStoreConfigurationSetLocalStorageDirectory', 'LocalStorage'],
  ['WKWebsiteDataStoreConfigurationSetIndexedDBDatabaseDirectory', 'IndexedDB'],
  ['WKWebsiteDataStoreConfigurationSetNetworkCacheDirectory', 'NetworkCache'],
  ['WKWebsiteDataStoreConfigurationSetCacheStorageDirectory', 'CacheStorage'],
  ['WKWebsiteDataStoreConfigurationSetServiceWorkerRegistrationDirectory', 'ServiceWorkers'],
  ['WKWebsiteDataStoreConfigurationSetMediaKeysStorageDirectory', 'MediaKeys'],
  ['WKWebsiteDataStoreConfigurationSetWebSQLDatabaseDirectory', 'WebSQL'],
  ['WKWebsiteDataStoreConfigurationSetResourceLoadStatisticsDirectory', 'ResourceLoadStatistics'],
  ['WKWebsiteDataStoreConfigurationSetCookieStorageFile', 'cookies.db'],
];

let userDataPath: string | undefined;
let store: Pointer | null | undefined;

/** `app.getPath('userData')`, set before the first page; the store is built from it once. */
export const setUserDataPath = (path: string): void => {
  userDataPath = path;
};

const createAppDataStore = (): Pointer | null => {
  const api = loadOptionalWebKit2().dataStore;
  if (userDataPath === undefined || api === undefined) {
    return null;
  }
  const root = join(userDataPath, 'WebKit');
  try {
    mkdirSync(root, { recursive: true });
  } catch (error) {
    log.warn(`cannot create ${root}; web data stays in WinCairo's shared default store`, error);
    return null;
  }
  const config = api.WKWebsiteDataStoreConfigurationCreate();
  if (config === null) {
    return null;
  }
  for (const [setter, folder] of FOLDERS) {
    const pathRef = wkString(join(root, folder));
    api[setter](config, pathRef);
    wkRelease(pathRef);
  }
  const created = api.WKWebsiteDataStoreCreateWithConfiguration(config);
  wkRelease(config);
  return created;
};

/**
 * The app's own website data store under userData, as Electron keeps each app's cookies and
 * storage; `null` (no userData path, or an engine without the calls) keeps WinCairo's default
 * store, one folder every WinCairo app of the user shares. Built once, never freed.
 */
export const appDataStore = (): Pointer | null => {
  store ??= createAppDataStore();
  return store;
};

let sharedContext: Pointer | null = null;

const sharedWebKitContext = (): Pointer => {
  if (sharedContext !== null) {
    return sharedContext;
  }
  const s = loadWebKit2().symbols;
  const contextConfig = s.WKContextConfigurationCreate();
  if (contextConfig === null) {
    throw new FFIError('WKContextConfigurationCreate returned NULL');
  }
  const context = s.WKContextCreateWithConfiguration(contextConfig);
  wkRelease(contextConfig);
  if (context === null) {
    throw new FFIError('WKContextCreateWithConfiguration returned NULL');
  }
  sharedContext = context;
  return context;
};

/** A page configuration with the shared process pool, the app's store and Electron's file:// access. */
export const shareEngineContext = (pageConfig: Pointer): void => {
  const s = loadWebKit2().symbols;
  s.WKPageConfigurationSetContext(pageConfig, sharedWebKitContext());
  const store = appDataStore();
  if (store !== null) {
    loadOptionalWebKit2().dataStore?.WKPageConfigurationSetWebsiteDataStore(pageConfig, store);
  }
  // Electron's default file:// privileges; universal access (CORS for http too) stays off.
  const preferences = s.WKPreferencesCreate();
  if (preferences !== null) {
    s.WKPreferencesSetFileAccessFromFileURLsAllowed(preferences, 1);
    s.WKPageConfigurationSetPreferences(pageConfig, preferences);
    wkRelease(preferences);
  }
};
