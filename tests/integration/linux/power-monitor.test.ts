import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  getSystemBus,
  probeSystemBusUnchecked,
  resetSystemBusCacheForTesting,
} from '../../../src/main/platform/linux/linux-dbus';
import { observePowerEvents } from '../../../src/main/platform/linux/linux-power-monitor';

// Linux-only (xvfb). Proves the bus calls resolve FAST and never hang (the 4-hour-hang scar
// class). The live system-bus
// path is gated by BUNMASKA_ENABLE_LINUX_POWER, which CI never sets, so getSystemBus() is a
// deterministic null no-op here; probeSystemBusUnchecked() exercises the REAL
// g_bus_get_sync to confirm it returns promptly whether or not a system bus is present.
if (currentPlatform() === 'linux') {
  describe('Linux powerMonitor backend (GDBus/logind)', () => {
    test('getSystemBus() is a fast null no-op without the env gate', () => {
      resetSystemBusCacheForTesting();
      const start = performance.now();
      const bus = getSystemBus();
      expect(performance.now() - start).toBeLessThan(2000);
      expect(bus).toBeNull();
    });

    test('the real g_bus_get_sync resolves promptly and never hangs', () => {
      // Returns a connection (bus present) or null (absent); either way it must be FAST.
      const start = performance.now();
      const conn = probeSystemBusUnchecked();
      expect(performance.now() - start).toBeLessThan(5000);
      expect(conn === null || typeof conn === 'number').toBe(true);
    });

    test('observePowerEvents is a safe no-op when the gate is off', () => {
      resetSystemBusCacheForTesting();
      const fired: string[] = [];
      expect(() =>
        observePowerEvents({
          onSuspend: () => fired.push('suspend'),
          onResume: () => fired.push('resume'),
          onLockScreen: () => fired.push('lock-screen'),
          onUnlockScreen: () => fired.push('unlock-screen'),
        }),
      ).not.toThrow();
      expect(fired).toEqual([]);
    });
  });
}
