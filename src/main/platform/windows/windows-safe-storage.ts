import { type Pointer, ptr, read, toArrayBuffer } from 'bun:ffi';
import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { FFIError } from '../../../common/errors';
import { keepAlive } from '../keep-alive';
import { type KeyIdentity, type KeyringBackend, LEGACY_SHARED_KEY } from '../services';
import { CRYPTPROTECT_UI_FORBIDDEN, loadCrypt32 } from './win32-crypt-ffi';
import { loadKernel32 } from './win32-ffi';

// The AES key never touches disk in the clear: only its DPAPI seal (bound to the Windows
// user) is stored (D036).

/** `DATA_BLOB { DWORD cbData; BYTE* pbData; }` on x64. */
const BLOB_SIZE = 16;
const BLOB_PBDATA_OFFSET = 8;

/** The one key file every alpha build shared. */
const LEGACY_KEY_FILE = 'safestorage.key';

/** Distinct names get distinct files: a name that had to be escaped or cut also carries its hash. */
export const keyFileName = (identity: KeyIdentity): string => {
  if (identity === LEGACY_SHARED_KEY) {
    return LEGACY_KEY_FILE;
  }
  const safe = identity.replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 64);
  const hash = createHash('sha256').update(identity).digest('hex').slice(0, 16);
  return `safestorage.${safe === identity ? safe : `${safe}-${hash}`}.key`;
};

/** Per user and app, in `BUNMASKA_HOME` or `~/.bunmaska`: where alpha builds kept theirs. */
const keyFilePath = (identity: KeyIdentity): string =>
  join(process.env['BUNMASKA_HOME'] ?? join(homedir(), '.bunmaska'), keyFileName(identity));

/** Build an input `DATA_BLOB` pointing at `data` (kept alive by the caller). */
const inputBlob = (data: Uint8Array): Uint8Array => {
  const blob = new Uint8Array(BLOB_SIZE);
  const view = new DataView(blob.buffer);
  view.setUint32(0, data.length, true);
  view.setBigUint64(BLOB_PBDATA_OFFSET, BigInt(ptr(data)), true);
  return blob;
};

/** Run one DPAPI call over `data`, copying out and `LocalFree`ing the system-allocated result. */
const dpapiTransform = (
  fn: (inPtr: ReturnType<typeof ptr>, outPtr: ReturnType<typeof ptr>) => number,
  data: Uint8Array,
  label: string,
): Uint8Array => {
  const inBlob = inputBlob(data);
  const outBlob = new Uint8Array(BLOB_SIZE);
  const outPtr = ptr(outBlob);
  const ok = fn(ptr(inBlob), outPtr);
  keepAlive([data, inBlob]); // only the blob points at data: held until DPAPI has read it
  if (ok === 0) {
    throw new FFIError(`safeStorage: ${label} failed`);
  }
  // Native writes land behind ptr(): read them via read.*, never the JS array (CODEMAP).
  const size = read.u32(outPtr, 0);
  const dataPtr = read.ptr(outPtr, BLOB_PBDATA_OFFSET) as Pointer;
  const result = new Uint8Array(toArrayBuffer(dataPtr, 0, size)).slice();
  loadKernel32().symbols.LocalFree(BigInt(dataPtr));
  return result;
};

/** Seal `data` to the current Windows user with DPAPI. Exported for integration tests. */
export const dpapiProtect = (data: Uint8Array): Uint8Array =>
  dpapiTransform(
    (inPtr, outPtr) =>
      loadCrypt32().symbols.CryptProtectData(
        inPtr,
        null,
        null,
        null,
        null,
        CRYPTPROTECT_UI_FORBIDDEN,
        outPtr,
      ),
    data,
    'CryptProtectData',
  );

/** Open a DPAPI blob produced by {@link dpapiProtect}. Throws on a wrong user/tamper. */
export const dpapiUnprotect = (data: Uint8Array): Uint8Array =>
  dpapiTransform(
    (inPtr, outPtr) =>
      loadCrypt32().symbols.CryptUnprotectData(
        inPtr,
        null,
        null,
        null,
        null,
        CRYPTPROTECT_UI_FORBIDDEN,
        outPtr,
      ),
    data,
    'CryptUnprotectData',
  );

/** null only when the file does not exist: one that cannot be read or unsealed throws. */
export const readSealedKey = (
  path: string,
  unseal: (sealed: Uint8Array) => Uint8Array,
): Buffer | null => {
  let sealed: Buffer;
  try {
    sealed = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }
    throw error;
  }
  return Buffer.from(unseal(sealed));
};

/**
 * Two processes of one app can race on first launch, so publish with an exclusive hard link and
 * keep whichever file won (D036): overwriting would orphan the winner's ciphertexts.
 */
export const writeSealedKey = (path: string, sealed: Uint8Array): void => {
  mkdirSync(dirname(path), { recursive: true });
  const staged = `${path}.${process.pid}.tmp`;
  writeFileSync(staged, sealed);
  try {
    linkSync(staged, path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  } finally {
    unlinkSync(staged);
  }
};

export const windowsDpapiBackend: KeyringBackend = {
  // DPAPI ships with every Windows install.
  isAvailable: (): boolean => true,
  readKey: (identity) => readSealedKey(keyFilePath(identity), dpapiUnprotect),
  writeKey: (appName, key) => writeSealedKey(keyFilePath(appName), dpapiProtect(key)),
};
