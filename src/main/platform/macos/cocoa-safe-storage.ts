import { ptr } from 'bun:ffi';
import { type KeyIdentity, type KeyringBackend, LEGACY_SHARED_KEY } from '../services';
import { nsString } from './cocoa-foundation';
import { msgSendPtrPtr } from './cocoa-msgsend-variants';
import { nsDataFromBytes, nsDataToBytes } from './cocoa-native-image';
import { cocoa } from './cocoa-runtime';
import type { Handle } from './objc';
import { loadSecurityFFI, secConstants } from './security-ffi';

// SecItem matches dictionary keys by pointer: always use the exported kSec* constants (security-ffi.ts).

const ERR_SEC_SUCCESS = 0;
const ERR_SEC_ITEM_NOT_FOUND = -25300;
const ERR_SEC_DUPLICATE_ITEM = -25299;

const dictSet = (dict: Handle, value: Handle, key: Handle): void => {
  const rt = cocoa();
  msgSendPtrPtr(dict, rt.selectors.get('setObject:forKey:'), value, key);
};

/** The {class, service, account} identity dictionary every Keychain op starts from. */
const identityQuery = (service: string, account: string): Handle => {
  const k = secConstants();
  const rt = cocoa();
  const dict = rt.msgSend(rt.classes.get('NSMutableDictionary'), rt.selectors.get('dictionary'));
  dictSet(dict, k.kSecClassGenericPassword, k.kSecClass);
  dictSet(dict, nsString(service), k.kSecAttrService);
  dictSet(dict, nsString(account), k.kSecAttrAccount);
  return dict;
};

/** The stored key, or null when no item exists; any other status (denied, cancelled) throws. */
const lookupKey = (service: string, account: string): Buffer | null => {
  const sec = loadSecurityFFI();
  const k = secConstants();
  const query = identityQuery(service, account);
  dictSet(query, k.kCFBooleanTrue, k.kSecReturnData);
  dictSet(query, k.kSecMatchLimitOne, k.kSecMatchLimit);
  const out = new BigUint64Array(1);
  const status = sec.symbols.SecItemCopyMatching(query, ptr(out));
  if (status === ERR_SEC_ITEM_NOT_FOUND) {
    return null;
  }
  if (status !== ERR_SEC_SUCCESS) {
    throw new Error(`safeStorage: SecItemCopyMatching failed (OSStatus ${status})`);
  }
  const cfData = out[0] ?? 0n;
  const copy = Buffer.from(nsDataToBytes(cfData));
  sec.symbols.CFRelease(cfData); // Copy ownership rule: the caller releases.
  return copy;
};

/** A duplicate item is kept, never replaced: a concurrent first run may have added its key. */
const addKey = (service: string, account: string, key: Buffer): void => {
  const sec = loadSecurityFFI();
  const k = secConstants();
  const query = identityQuery(service, account);
  const data = nsDataFromBytes(key);
  dictSet(query, data, k.kSecValueData);
  cocoa().msgSend(data, cocoa().selectors.get('release')); // the dictionary retains it
  // The file-based login keychain ignores this (it stores no pdmn), but it never syncs to iCloud.
  dictSet(query, k.kSecAttrAccessibleWhenUnlockedThisDeviceOnly, k.kSecAttrAccessible);
  const status = sec.symbols.SecItemAdd(query, null);
  if (status !== ERR_SEC_SUCCESS && status !== ERR_SEC_DUPLICATE_ITEM) {
    throw new Error(`safeStorage: SecItemAdd failed (OSStatus ${status})`);
  }
};

/** One account per app name under `service`, plus the alpha builds' shared `legacyAccount`. */
export const makeMacosKeychainBackend = (
  service: string,
  legacyAccount: string,
): KeyringBackend => {
  const account = (identity: KeyIdentity): string =>
    identity === LEGACY_SHARED_KEY ? legacyAccount : identity;
  return {
    // Never request the secret here: reading data can raise a blocking Keychain ACL prompt.
    isAvailable: () => {
      try {
        const query = identityQuery(service, legacyAccount);
        const status = loadSecurityFFI().symbols.SecItemCopyMatching(query, null);
        return status === ERR_SEC_SUCCESS || status === ERR_SEC_ITEM_NOT_FOUND;
      } catch {
        return false;
      }
    },
    readKey: (identity) => lookupKey(service, account(identity)),
    writeKey: (appName, key) => addKey(service, appName, key),
  };
};

/** Delete the Keychain item for `service`/`account` (test cleanup). Best-effort. */
export const deleteMacosKeychainItem = (service: string, account: string): void => {
  loadSecurityFFI().symbols.SecItemDelete(identityQuery(service, account));
};

export const macosKeychainBackend = makeMacosKeychainBackend(
  'dev.bunmaska.safeStorage',
  'master-key',
);
