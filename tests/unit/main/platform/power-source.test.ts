import { describe, expect, test } from 'bun:test';
import { createPowerSourceLatch } from '../../../../src/main/platform/power-source';
import type { PowerEventHandlers } from '../../../../src/main/platform/services';

const recorder = (): { fired: string[]; handlers: PowerEventHandlers } => {
  const fired: string[] = [];
  return {
    fired,
    handlers: {
      onSuspend: () => undefined,
      onResume: () => undefined,
      onLockScreen: () => undefined,
      onUnlockScreen: () => undefined,
      onAc: () => fired.push('on-ac'),
      onBattery: () => fired.push('on-battery'),
    },
  };
};

describe('createPowerSourceLatch', () => {
  test('the first reading only seeds, and a repeated reading emits nothing', () => {
    const { fired, handlers } = recorder();
    const latch = createPowerSourceLatch();
    latch.report(true, handlers);
    latch.report(true, handlers);
    expect(fired).toEqual([]);
  });

  test('each switch emits its event once', () => {
    const { fired, handlers } = recorder();
    const latch = createPowerSourceLatch();
    for (const onBattery of [false, true, true, false, false]) {
      latch.report(onBattery, handlers);
    }
    expect(fired).toEqual(['on-battery', 'on-ac']);
  });

  test('after a reset the next reading seeds again, so a switch it missed is not reported', () => {
    const { fired, handlers } = recorder();
    const latch = createPowerSourceLatch();
    latch.report(false, handlers);
    latch.reset();
    latch.report(true, handlers);
    expect(fired).toEqual([]);
  });
});
