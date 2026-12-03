import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, test } from 'bun:test';
import {
  powerSourcePoll,
  readSysfsOnBattery,
} from '../../../../../src/main/platform/linux/linux-power-monitor';
import type { PowerEventHandlers } from '../../../../../src/main/platform/services';

const supply = (dir: string, name: string, files: Record<string, string>): void => {
  const path = join(dir, name);
  mkdirSync(path);
  for (const [file, value] of Object.entries(files)) {
    writeFileSync(join(path, file), `${value}\n`);
  }
};

describe('readSysfsOnBattery', () => {
  test('false when an AC adapter is online', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunmaska-ps-'));
    supply(dir, 'AC', { type: 'Mains', online: '1' });
    supply(dir, 'BAT0', { type: 'Battery', status: 'Charging' });
    expect(readSysfsOnBattery(dir)).toBe(false);
  });

  test('true when AC is offline and a battery is discharging', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunmaska-ps-'));
    supply(dir, 'AC', { type: 'Mains', online: '0' });
    supply(dir, 'BAT0', { type: 'Battery', status: 'Discharging' });
    expect(readSysfsOnBattery(dir)).toBe(true);
  });

  test('false on a desktop whose only discharging battery is a wireless mouse', () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunmaska-ps-'));
    supply(dir, 'hidpp_battery_0', { type: 'Battery', scope: 'Device', status: 'Discharging' });
    expect(readSysfsOnBattery(dir)).toBe(false);
  });

  test('false when the directory is missing', () => {
    expect(readSysfsOnBattery(join(tmpdir(), 'bunmaska-no-such-ps'))).toBe(false);
  });
});

describe('powerSourcePoll', () => {
  const setup = (readings: boolean[]) => {
    const fired: string[] = [];
    let reads = 0;
    let wanted = true;
    const handlers: PowerEventHandlers = {
      onSuspend: () => undefined,
      onResume: () => undefined,
      onLockScreen: () => undefined,
      onUnlockScreen: () => undefined,
      onAc: () => fired.push('on-ac'),
      onBattery: () => fired.push('on-battery'),
      wantsPowerSource: () => wanted,
    };
    const tick = powerSourcePoll(() => readings[reads++] ?? false);
    return {
      fired,
      reads: () => reads,
      setWanted: (value: boolean) => {
        wanted = value;
      },
      tick: () => tick(handlers),
    };
  };

  test('emits only on a switch, not for the first reading', () => {
    const poll = setup([false, false, true, false]);
    for (let i = 0; i < 4; i += 1) {
      poll.tick();
    }
    expect(poll.fired).toEqual(['on-battery', 'on-ac']);
  });

  test('reads nothing while no one listens, and a switch it missed is not reported late', () => {
    const poll = setup([false, true, true]);
    poll.tick();
    poll.setWanted(false);
    poll.tick();
    expect(poll.reads()).toBe(1);
    poll.setWanted(true);
    poll.tick();
    poll.tick();
    expect(poll.fired).toEqual([]);
  });
});
