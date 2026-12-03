import { randomBytes } from 'node:crypto';
import { afterEach, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  deleteMacosKeychainItem,
  makeMacosKeychainBackend,
} from '../../../src/main/platform/macos/cocoa-safe-storage';
import { secConstants } from '../../../src/main/platform/macos/security-ffi';
import { LEGACY_SHARED_KEY } from '../../../src/main/platform/services';

// Exercises the REAL login Keychain, but only PROBE items these tests create and delete, so the
// production 'dev.bunmaska.safeStorage' items are never touched. GitHub's macOS runners run in an
// unlocked login session, so SecItemAdd/CopyMatching/Delete complete without a prompt.
const PROBE_SERVICE = 'dev.bunmaska.safeStorage.integration-probe';
const PROBE_APP = 'probe-app';
const PROBE_LEGACY = 'probe-legacy';

if (currentPlatform() === 'macos') {
  describe('cocoa-safe-storage (real Keychain)', () => {
    const keychain = makeMacosKeychainBackend(PROBE_SERVICE, PROBE_LEGACY);

    afterEach(() => {
      deleteMacosKeychainItem(PROBE_SERVICE, PROBE_APP);
      deleteMacosKeychainItem(PROBE_SERVICE, PROBE_LEGACY);
    });

    test('the kSec* / kCFBoolean constants resolve to distinct non-null CFTypeRefs', () => {
      const k = secConstants();
      const values = Object.values(k);
      expect(values.every((v) => v !== 0n)).toBe(true);
      expect(new Set(values).size).toBe(values.length);
    });

    test('isAvailable is true before and after the key item exists', () => {
      expect(keychain.isAvailable()).toBe(true);
      keychain.writeKey(PROBE_LEGACY, randomBytes(32));
      expect(keychain.isAvailable()).toBe(true);
    });

    test('a missing item reads as null, not as an error', () => {
      expect(keychain.readKey(PROBE_APP)).toBeNull();
    });

    test('a written key reads back, and a second write never replaces it', () => {
      const first = randomBytes(32);
      keychain.writeKey(PROBE_APP, first);
      keychain.writeKey(PROBE_APP, randomBytes(32));
      expect(keychain.readKey(PROBE_APP)).toEqual(first);
    });

    test('the legacy identity reads the legacy account, apart from the app items', () => {
      const legacy = randomBytes(32);
      keychain.writeKey(PROBE_LEGACY, legacy);
      expect(keychain.readKey(LEGACY_SHARED_KEY)).toEqual(legacy);
      expect(keychain.readKey(PROBE_APP)).toBeNull();
    });
  });
}
