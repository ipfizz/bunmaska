import { CString, type Pointer } from 'bun:ffi';
import { type KeyIdentity, type KeyringBackend, LEGACY_SHARED_KEY } from '../services';
import { cstr } from '../cstr';
import { APP_ATTRIBUTE, loadLibsecretFFI, secretSchema } from './libsecret-ffi';

// The key is stored as hex: libsecret passwords are NUL-terminated C strings. Env gate and a
// non-blocking isAvailable per D036.
// ponytail: the *_sync calls block the JS thread on a keyring unlock prompt; prefetch async at app ready.

const liveKeyringEnabled = (): boolean => process.env['BUNMASKA_ENABLE_LINUX_KEYRING'] === '1';

type Item = {
  readonly schema: Pointer;
  readonly attribute: Uint8Array | null;
  readonly value: Uint8Array | null;
};

/** An app's item is found by its `application` attribute; the legacy one by its schema alone. */
const itemFor = (identity: KeyIdentity): Item =>
  identity === LEGACY_SHARED_KEY
    ? { schema: secretSchema('legacy'), attribute: null, value: null }
    : { schema: secretSchema('app'), attribute: cstr(APP_ATTRIBUTE), value: cstr(identity) };

const takePassword = (password: Pointer): string => {
  const value = new CString(password).toString();
  loadLibsecretFFI().symbols.secret_password_free(password);
  return value;
};

/** null when absent or on any error. */
const lookupHex = (item: Item): string | null => {
  const lib = loadLibsecretFFI();
  let result: Pointer | null;
  try {
    result = lib.symbols.secret_password_lookup_sync(
      item.schema,
      null,
      null,
      item.attribute,
      item.value,
      null,
    );
  } catch {
    return null;
  }
  return result === null ? null : takePassword(result);
};

const storeHex = (appName: string, hex: string): void => {
  const item = itemFor(appName);
  const ok = loadLibsecretFFI().symbols.secret_password_store_sync(
    item.schema,
    null,
    cstr(`${appName} Safe Storage`),
    cstr(hex),
    null,
    null,
    item.attribute,
    item.value,
    null,
  );
  if (ok === 0) {
    throw new Error('safeStorage: failed to store key in the Linux keyring');
  }
};

export const linuxLibsecretBackend: KeyringBackend = {
  isAvailable: () => {
    if (!liveKeyringEnabled()) {
      return false;
    }
    try {
      loadLibsecretFFI();
      return true;
    } catch {
      return false;
    }
  },
  readKey: (identity) => {
    const hex = lookupHex(itemFor(identity));
    return hex === null ? null : Buffer.from(hex, 'hex');
  },
  // ponytail: libsecret's store replaces an item with the same attributes; there is no add-if-absent.
  writeKey: (appName, key) => storeHex(appName, key.toString('hex')),
};
