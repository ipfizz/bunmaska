import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { linuxLibsecretBackend } from '../../../src/main/platform/linux/libsecret-keyring';

// isAvailable() is FALSE + non-blocking in CI: the BUNMASKA_ENABLE_LINUX_KEYRING gate is
// unset, so the blocking D-Bus store/lookup path is never reached (no keyring daemon is
// installed, by design).
if (currentPlatform() === 'linux') {
  describe('libsecret safeStorage backend (Linux)', () => {
    test('isAvailable() returns false without the env gate and never blocks', () => {
      // The gate is unset in CI → no keyring round-trip is attempted.
      expect(process.env['BUNMASKA_ENABLE_LINUX_KEYRING']).not.toBe('1');
      expect(linuxLibsecretBackend.isAvailable()).toBe(false);
    });
  });
}
