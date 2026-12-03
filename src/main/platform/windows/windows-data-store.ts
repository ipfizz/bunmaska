import type { Pointer } from 'bun:ffi';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { createLogger } from '../../../common/logger';
import { wkRelease, wkString } from './webkit-string';
import { loadOptionalWebKit2 } from './webkit2-ffi';

const log = createLogger('windows-data-store');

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
