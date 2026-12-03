import { CString, type Pointer, read } from 'bun:ffi';
import { existsSync } from 'node:fs';
import { type KeyIdentity, type KeyringBackend, LEGACY_SHARED_KEY } from '../services';
import { cstr } from '../cstr';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { APP_ATTRIBUTE, loadLibsecretFFI, SECRET_SEARCH_NONE, secretSchema } from './libsecret-ffi';
import { busNameAvailable, probeSessionBusUnchecked } from './linux-dbus';

// The key is stored as hex: libsecret passwords are NUL-terminated C strings. Env gate per D036;
// isAvailable asks only the bus daemon, with bounded calls (D038), never the keyring itself.
// ponytail: the *_sync calls block the JS thread on a keyring unlock prompt; prefetch async at app ready.

const SECRET_SERVICE = 'org.freedesktop.secrets';

const liveKeyringEnabled = (): boolean => process.env['BUNMASKA_ENABLE_LINUX_KEYRING'] === '1';

/** False where libsecret may use its file backend instead: Flatpak, Snap, or SECRET_BACKEND. */
const usesSecretService = (): boolean =>
  !existsSync('/.flatpak-info') &&
  process.env['SNAP_NAME'] === undefined &&
  (process.env['SECRET_BACKEND'] || 'service') === 'service';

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

/** Frees a reported GError and throws its message. GError { domain @0; code @4; message @8 }. */
const throwIfError = (errorOut: BigUint64Array, call: string): void => {
  const error = errorOut[0] ?? 0n;
  if (error === 0n) {
    return;
  }
  const message = read.ptr(error, 8);
  const text = message === 0 ? 'no message' : new CString(message as Pointer).toString();
  loadGlibFFI().symbols.g_error_free(error);
  throw new Error(`safeStorage: ${call} failed: ${text}`);
};

const lookupHex = (item: Item): string | null => {
  const lib = loadLibsecretFFI().symbols;
  const errorOut = new BigUint64Array(1);
  const password = lib.secret_password_lookup_sync(
    item.schema,
    null,
    errorOut,
    item.attribute,
    item.value,
    null,
  );
  throwIfError(errorOut, 'secret_password_lookup_sync');
  if (password === null) {
    return null;
  }
  const hex = new CString(password).toString();
  lib.secret_password_free(password);
  return hex;
};

/** Whether a matching item exists, locked or not, without prompting or loading its secret. */
const itemExists = (item: Item): boolean => {
  const errorOut = new BigUint64Array(1);
  const list = loadLibsecretFFI().symbols.secret_password_search_sync(
    item.schema,
    SECRET_SEARCH_NONE,
    null,
    errorOut,
    item.attribute,
    item.value,
    null,
  );
  throwIfError(errorOut, 'secret_password_search_sync');
  if (list === null) {
    return false;
  }
  // GList { data @0; next @8 }: unref every item, then free the cells.
  const unref = loadGObjectFFI().symbols.g_object_unref;
  for (let node = Number(list); node !== 0; node = read.ptr(node, 8)) {
    const object = read.ptr(node, 0);
    if (object !== 0) {
      unref(object as Pointer);
    }
  }
  loadGlibFFI().symbols.g_list_free(list);
  return true;
};

const readKey = (identity: KeyIdentity): Buffer | null => {
  const item = itemFor(identity);
  const hex = lookupHex(item);
  if (hex !== null) {
    return Buffer.from(hex, 'hex');
  }
  // NULL with no GError is also a dismissed unlock prompt: an item that exists but could not be
  // read must throw, or the caller would take it as absent and mint a replacement key.
  if (itemExists(item)) {
    throw new Error('safeStorage: the keyring is locked (was its unlock prompt dismissed?)');
  }
  return null;
};

const writeKey = (appName: string, key: Buffer): void => {
  const item = itemFor(appName);
  // ponytail: libsecret's store replaces a matching item, so this check-then-store can still race.
  if (itemExists(item)) {
    return;
  }
  const errorOut = new BigUint64Array(1);
  const stored = loadLibsecretFFI().symbols.secret_password_store_sync(
    item.schema,
    null,
    cstr(`${appName} Safe Storage`),
    cstr(key.toString('hex')),
    null,
    errorOut,
    item.attribute,
    item.value,
    null,
  );
  throwIfError(errorOut, 'secret_password_store_sync');
  if (stored === 0) {
    throw new Error('safeStorage: the Linux keyring did not store the key');
  }
};

export const linuxLibsecretBackend: KeyringBackend = {
  isAvailable: () => {
    if (!liveKeyringEnabled()) {
      return false;
    }
    try {
      loadLibsecretFFI();
      if (!usesSecretService()) {
        return true;
      }
      // libsecret reports a missing Secret Service only once a key is needed, so ask up front.
      const bus = probeSessionBusUnchecked();
      return bus !== null && busNameAvailable(bus, SECRET_SERVICE);
    } catch {
      return false;
    }
  },
  readKey,
  writeKey,
};
