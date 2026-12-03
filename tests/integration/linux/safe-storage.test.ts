import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { linuxLibsecretBackend } from '../../../src/main/platform/linux/libsecret-keyring';

// The keyring is on by default. isAvailable() asks only the bus daemon, with bounded calls, so
// it answers promptly with or without a Secret Service (CI installs none, by design).
if (currentPlatform() === 'linux') {
  describe('libsecret safeStorage backend (Linux)', () => {
    test('isAvailable() answers within the call bounds and never throws', () => {
      const start = performance.now();
      expect(typeof linuxLibsecretBackend.isAvailable()).toBe('boolean');
      expect(performance.now() - start).toBeLessThan(11000);
    }, 15000);

    test('BUNMASKA_ENABLE_LINUX_KEYRING=0 reports no keyring without asking the bus', () => {
      process.env['BUNMASKA_ENABLE_LINUX_KEYRING'] = '0';
      try {
        expect(linuxLibsecretBackend.isAvailable()).toBe(false);
      } finally {
        delete process.env['BUNMASKA_ENABLE_LINUX_KEYRING'];
      }
    });
  });
}
