import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  getSystemBus,
  probeSystemBusUnchecked,
  resetSystemBusCacheForTesting,
} from '../../../src/main/platform/linux/linux-dbus';
import {
  linuxGetSystemIdleState,
  observePowerEvents,
} from '../../../src/main/platform/linux/linux-power-monitor';

// Linux-only (xvfb). Proves the bus calls resolve FAST and never hang (the 4-hour-hang scar
// class): sleep and lock tracking is on by default, and every call it makes is bounded.
if (currentPlatform() === 'linux') {
  describe('Linux powerMonitor backend (logind)', () => {
    test('the real g_bus_get_sync resolves promptly and never hangs', () => {
      // Returns a connection (bus present) or null (absent); either way it must be FAST.
      const start = performance.now();
      const conn = probeSystemBusUnchecked();
      expect(performance.now() - start).toBeLessThan(5000);
      expect(conn === null || typeof conn === 'number').toBe(true);
    });

    test('BUNMASKA_ENABLE_LINUX_POWER=0 keeps the system bus untouched', () => {
      process.env['BUNMASKA_ENABLE_LINUX_POWER'] = '0';
      try {
        resetSystemBusCacheForTesting();
        expect(getSystemBus()).toBeNull();
      } finally {
        delete process.env['BUNMASKA_ENABLE_LINUX_POWER'];
        resetSystemBusCacheForTesting();
      }
    });

    test('observing finds this session within the call bounds and fires nothing by itself', () => {
      const fired: string[] = [];
      const start = performance.now();
      observePowerEvents({
        onSuspend: () => fired.push('suspend'),
        onResume: () => fired.push('resume'),
        onLockScreen: () => fired.push('lock-screen'),
        onUnlockScreen: () => fired.push('unlock-screen'),
        wantsPowerSource: () => false,
      });
      expect(performance.now() - start).toBeLessThan(16000);
      expect(fired).toEqual([]);
      expect(['unknown', 'locked']).toContain(linuxGetSystemIdleState(60));
    }, 20000);
  });
}
