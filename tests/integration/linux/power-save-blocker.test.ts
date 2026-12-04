import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  probeSessionBusUnchecked,
  resetSessionBusCacheForTesting,
} from '../../../src/main/platform/linux/linux-dbus';
import { linuxPowerSaveBlockerBackend } from '../../../src/main/platform/linux/linux-power-save-blocker';

// Linux-only (xvfb). The blocker is on by default; every call it makes is bounded, so it must
// answer promptly whether or not the runner has a session bus or a ScreenSaver service.
if (currentPlatform() === 'linux') {
  describe('Linux powerSaveBlocker backend (ScreenSaver)', () => {
    test('the real g_bus_get_sync(SESSION) resolves promptly and never hangs', () => {
      const start = performance.now();
      const conn = probeSessionBusUnchecked();
      expect(performance.now() - start).toBeLessThan(5000);
      expect(conn === null || typeof conn === 'number').toBe(true);
    });

    test('acquire and release answer within the call bound, a cookie or null', () => {
      resetSessionBusCacheForTesting();
      const start = performance.now();
      const handle = linuxPowerSaveBlockerBackend.acquire('prevent-display-sleep', 'Bunmaska Test');
      if (handle !== null) {
        linuxPowerSaveBlockerBackend.release(handle);
      }
      expect(performance.now() - start).toBeLessThan(11000);
      expect(handle === null || typeof handle === 'number').toBe(true);
    }, 15000);

    test('BUNMASKA_ENABLE_LINUX_POWER_BLOCKER=0 turns acquire into a fast null no-op', () => {
      process.env['BUNMASKA_ENABLE_LINUX_POWER_BLOCKER'] = '0';
      try {
        const start = performance.now();
        expect(linuxPowerSaveBlockerBackend.acquire('prevent-app-suspension')).toBeNull();
        expect(performance.now() - start).toBeLessThan(100);
      } finally {
        delete process.env['BUNMASKA_ENABLE_LINUX_POWER_BLOCKER'];
      }
    });
  });
}
