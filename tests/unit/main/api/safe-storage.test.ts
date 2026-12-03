import { createCipheriv, randomBytes } from 'node:crypto';
import { afterEach, describe, expect, test } from 'bun:test';
import { InvalidArgumentError, BunmaskaError } from '../../../../src/common/errors';
import { app } from '../../../../src/main/api/app';
import {
  safeStorage,
  setSafeStorageBackendForTesting,
} from '../../../../src/main/api/safe-storage';
import {
  type KeyIdentity,
  type KeyringBackend,
  LEGACY_SHARED_KEY,
} from '../../../../src/main/platform/services';

type FakeKeyring = KeyringBackend & { readonly items: Map<KeyIdentity, Buffer> };

/** An in-memory keyring; like the OS backends, `writeKey` keeps an item that already exists. */
const makeKeyring = (items: ReadonlyArray<readonly [KeyIdentity, Buffer]> = []): FakeKeyring => {
  const store = new Map<KeyIdentity, Buffer>(items);
  return {
    items: store,
    isAvailable: () => true,
    readKey: (identity) => store.get(identity) ?? null,
    writeKey: (appName, key) => {
      if (!store.has(appName)) {
        store.set(appName, key);
      }
    },
  };
};

/** Sealed exactly as alpha builds did, `[0x01][iv:12][ciphertext][tag:16]`: never change it. */
const alphaBlob = (key: Buffer, text: string): Buffer => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([Buffer.from([0x01]), iv, ciphertext, cipher.getAuthTag()]);
};

const fakeUnavailable: KeyringBackend = {
  isAvailable: () => false,
  readKey: () => {
    throw new Error('keyring unavailable');
  },
  writeKey: () => {
    throw new Error('keyring unavailable');
  },
};

afterEach(() => {
  setSafeStorageBackendForTesting(undefined);
});

describe('safeStorage crypto round-trip', () => {
  test('round-trips ASCII, Unicode, empty, and a long string', () => {
    setSafeStorageBackendForTesting(makeKeyring());
    for (const s of ['hello', 'café - 日本語 - 🎉', '', 'x'.repeat(100_000)]) {
      expect(safeStorage.decryptString(safeStorage.encryptString(s))).toBe(s);
    }
  });

  test('the blob is versioned with a fresh IV each time but decrypts the same', () => {
    setSafeStorageBackendForTesting(makeKeyring());
    const a = safeStorage.encryptString('secret');
    const b = safeStorage.encryptString('secret');
    expect(a[0]).toBe(0x01);
    expect(a.length).toBe(1 + 12 + Buffer.byteLength('secret') + 16);
    expect(a.equals(b)).toBe(false); // random IV → different ciphertext
    expect(safeStorage.decryptString(a)).toBe('secret');
    expect(safeStorage.decryptString(b)).toBe('secret');
  });
});

describe('safeStorage tamper + format detection', () => {
  test('a flipped ciphertext byte fails authentication', () => {
    setSafeStorageBackendForTesting(makeKeyring());
    const blob = safeStorage.encryptString('top secret');
    blob.writeUInt8(blob.readUInt8(15) ^ 0xff, 15); // a ciphertext byte (past version+IV)
    expect(() => safeStorage.decryptString(blob)).toThrow();
  });

  test('a flipped auth-tag byte fails authentication', () => {
    setSafeStorageBackendForTesting(makeKeyring());
    const blob = safeStorage.encryptString('top secret');
    const last = blob.length - 1;
    blob.writeUInt8(blob.readUInt8(last) ^ 0xff, last);
    expect(() => safeStorage.decryptString(blob)).toThrow();
  });

  test('a too-short blob throws InvalidArgumentError', () => {
    setSafeStorageBackendForTesting(makeKeyring());
    expect(() => safeStorage.decryptString(Buffer.alloc(10))).toThrow(InvalidArgumentError);
  });

  test('an unknown version byte throws InvalidArgumentError', () => {
    setSafeStorageBackendForTesting(makeKeyring());
    const blob = safeStorage.encryptString('x');
    blob[0] = 0x02;
    expect(() => safeStorage.decryptString(blob)).toThrow(InvalidArgumentError);
  });

  test('a blob from one key cannot be decrypted with a different key', () => {
    setSafeStorageBackendForTesting(makeKeyring());
    const blob = safeStorage.encryptString('cross-key');
    setSafeStorageBackendForTesting(makeKeyring()); // mints another key + clears the cache
    expect(() => safeStorage.decryptString(blob)).toThrow();
  });
});

describe('safeStorage availability', () => {
  test('isEncryptionAvailable reflects the backend and never throws', () => {
    setSafeStorageBackendForTesting(makeKeyring());
    expect(safeStorage.isEncryptionAvailable()).toBe(true);
    setSafeStorageBackendForTesting(fakeUnavailable);
    expect(safeStorage.isEncryptionAvailable()).toBe(false);
  });

  test('encrypt/decrypt throw BunmaskaError when encryption is unavailable', () => {
    setSafeStorageBackendForTesting(fakeUnavailable);
    expect(() => safeStorage.encryptString('x')).toThrow(BunmaskaError);
    expect(() => safeStorage.decryptString(Buffer.alloc(29))).toThrow(BunmaskaError);
  });
});

describe('safeStorage key lookup', () => {
  test("uses the app's own key when it has one", () => {
    const own = randomBytes(32);
    setSafeStorageBackendForTesting(
      makeKeyring([
        [app.getName(), own],
        [LEGACY_SHARED_KEY, randomBytes(32)],
      ]),
    );
    expect(safeStorage.decryptString(alphaBlob(own, 'mine'))).toBe('mine');
  });

  test('opens blobs sealed with the key alpha builds shared, without adopting that key', () => {
    const legacy = randomBytes(32);
    const keyring = makeKeyring([[LEGACY_SHARED_KEY, legacy]]);
    setSafeStorageBackendForTesting(keyring);
    expect(safeStorage.decryptString(alphaBlob(legacy, 'token'))).toBe('token');
    const own = keyring.items.get(app.getName());
    expect(own).toHaveLength(32);
    expect(own).not.toEqual(legacy);
    expect(keyring.items.get(LEGACY_SHARED_KEY)).toEqual(legacy);
    expect(safeStorage.decryptString(safeStorage.encryptString('new'))).toBe('new');
  });

  test('never reads the shared alpha key until a blob needs it (it can prompt on macOS)', () => {
    const legacyReads: KeyIdentity[] = [];
    const keyring = makeKeyring([[LEGACY_SHARED_KEY, randomBytes(32)]]);
    setSafeStorageBackendForTesting({
      ...keyring,
      readKey: (identity) => {
        if (identity === LEGACY_SHARED_KEY) {
          legacyReads.push(identity);
        }
        return keyring.readKey(identity);
      },
    });
    expect(safeStorage.decryptString(safeStorage.encryptString('mine'))).toBe('mine');
    expect(legacyReads).toEqual([]);
  });

  test('mints and stores a new key when neither item exists', () => {
    const keyring = makeKeyring();
    setSafeStorageBackendForTesting(keyring);
    const blob = safeStorage.encryptString('fresh');
    expect(keyring.items.get(app.getName())).toHaveLength(32);
    expect(keyring.items.has(LEGACY_SHARED_KEY)).toBe(false);
    setSafeStorageBackendForTesting(keyring); // the next process reads the stored key back
    expect(safeStorage.decryptString(blob)).toBe('fresh');
  });

  test("a failed read of the app's own item throws and stores nothing", () => {
    const keyring = makeKeyring();
    setSafeStorageBackendForTesting({
      ...keyring,
      readKey: () => {
        throw new Error('unlock prompt dismissed');
      },
    });
    expect(() => safeStorage.encryptString('x')).toThrow('unlock prompt dismissed');
    expect(keyring.items.size).toBe(0);
  });

  test('a failed read of the shared alpha key surfaces, and the next decrypt asks again', () => {
    const legacy = randomBytes(32);
    const keyring = makeKeyring([[LEGACY_SHARED_KEY, legacy]]);
    let denied = true;
    setSafeStorageBackendForTesting({
      ...keyring,
      readKey: (identity) => {
        if (identity === LEGACY_SHARED_KEY && denied) {
          throw new Error('keychain access denied');
        }
        return keyring.readKey(identity);
      },
    });
    const blob = alphaBlob(legacy, 'old');
    expect(() => safeStorage.decryptString(blob)).toThrow('keychain access denied');
    denied = false;
    expect(safeStorage.decryptString(blob)).toBe('old');
  });

  test("a wrong-length key in the app's own item throws with its real length", () => {
    const keyring = makeKeyring([[app.getName(), Buffer.alloc(16)]]);
    setSafeStorageBackendForTesting(keyring);
    expect(() => safeStorage.encryptString('x')).toThrow(/16-byte key, expected 32/);
    expect(keyring.items.size).toBe(1);
  });

  test('a wrong-length shared alpha key throws with its real length', () => {
    setSafeStorageBackendForTesting(makeKeyring([[LEGACY_SHARED_KEY, Buffer.alloc(16)]]));
    const blob = alphaBlob(randomBytes(32), 'x');
    expect(() => safeStorage.decryptString(blob)).toThrow(/16-byte key, expected 32/);
  });

  test('adopts the key a concurrent first run stored before this one', () => {
    const winner = randomBytes(32);
    const keyring = makeKeyring();
    setSafeStorageBackendForTesting({
      ...keyring,
      writeKey: (identity, key) => {
        keyring.items.set(app.getName(), winner); // the other process stores its key first
        keyring.writeKey(identity, key);
      },
    });
    expect(safeStorage.decryptString(alphaBlob(winner, 'theirs'))).toBe('theirs');
  });

  test('throws rather than use a key the keyring did not keep', () => {
    setSafeStorageBackendForTesting({ ...makeKeyring(), writeKey: () => undefined }); // drops it
    expect(() => safeStorage.encryptString('x')).toThrow(BunmaskaError);
  });

  test('the keyring is read once per process', () => {
    const keyring = makeKeyring([[app.getName(), randomBytes(32)]]);
    let reads = 0;
    setSafeStorageBackendForTesting({
      ...keyring,
      readKey: (identity) => {
        reads += 1;
        return keyring.readKey(identity);
      },
    });
    safeStorage.encryptString('a');
    safeStorage.decryptString(safeStorage.encryptString('b'));
    expect(reads).toBe(1);
  });
});
