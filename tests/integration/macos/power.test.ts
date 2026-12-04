import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import {
  macosGetSystemIdleTime,
  observePowerEvents,
} from '../../../src/main/platform/macos/cocoa-power';
import { macosIsOnBatteryPower } from '../../../src/main/platform/macos/iokit-ffi';

// A real sleep, lock or unplug can't be triggered in CI: the observers are checked to attach,
// and the queries against what the OS reports.
describe.skipIf(currentPlatform() !== 'macos')('cocoa-power', () => {
  test('observePowerEvents attaches the sleep, lock and power-source observers', () => {
    expect(() =>
      observePowerEvents({
        onSuspend: () => undefined,
        onResume: () => undefined,
        onLockScreen: () => undefined,
        onUnlockScreen: () => undefined,
      }),
    ).not.toThrow();
  });

  test('the idle time is a whole, non-negative number of seconds', () => {
    const seconds = macosGetSystemIdleTime();
    expect(Number.isInteger(seconds)).toBe(true);
    expect(seconds).toBeGreaterThanOrEqual(0);
  });

  test('isOnBatteryPower agrees with the source pmset says the Mac draws from', () => {
    const drawing = Bun.spawnSync(['pmset', '-g', 'ps']).stdout.toString();
    expect(macosIsOnBatteryPower()).toBe(!drawing.includes("'AC Power'"));
  });
});
