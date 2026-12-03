import { describe, expect, test } from 'bun:test';
import {
  idleSecondsFromTicks,
  isBatteryFromAcLine,
  powerMessageDispatcher,
  WM_POWERBROADCAST,
  WM_WTSSESSION_CHANGE,
} from '../../../../../src/main/platform/windows/windows-power-monitor';

const PBT_APMSUSPEND = 0x0004;
const PBT_APMRESUMESUSPEND = 0x0007;
const PBT_APMPOWERSTATUSCHANGE = 0x000a;
const PBT_APMRESUMEAUTOMATIC = 0x0012;
const WTS_SESSION_LOCK = 0x7;
const WTS_SESSION_UNLOCK = 0x8;

/** A dispatcher over handlers that record what fired; `onBattery` is the power source it reads. */
const recorder = (onBattery: () => boolean = () => false) => {
  const events: string[] = [];
  const dispatch = powerMessageDispatcher(
    {
      onSuspend: () => events.push('suspend'),
      onResume: () => events.push('resume'),
      onLockScreen: () => events.push('lock'),
      onUnlockScreen: () => events.push('unlock'),
      onAc: () => events.push('ac'),
      onBattery: () => events.push('battery'),
    },
    onBattery,
  );
  return { events, dispatch };
};

describe('powerMessageDispatcher', () => {
  test('WM_POWERBROADCAST suspend fires onSuspend', () => {
    const { events, dispatch } = recorder();
    dispatch(WM_POWERBROADCAST, PBT_APMSUSPEND);
    expect(events).toEqual(['suspend']);
  });

  test('a user-initiated wake (automatic then user-present resume) fires onResume once', () => {
    const { events, dispatch } = recorder();
    dispatch(WM_POWERBROADCAST, PBT_APMRESUMEAUTOMATIC);
    dispatch(WM_POWERBROADCAST, PBT_APMRESUMESUSPEND);
    expect(events).toEqual(['resume']);
  });

  test('WM_WTSSESSION_CHANGE lock/unlock fire the screen handlers', () => {
    const { events, dispatch } = recorder();
    dispatch(WM_WTSSESSION_CHANGE, WTS_SESSION_LOCK);
    dispatch(WM_WTSSESSION_CHANGE, WTS_SESSION_UNLOCK);
    expect(events).toEqual(['lock', 'unlock']);
  });

  test('an unrelated message fires nothing', () => {
    const { events, dispatch } = recorder();
    dispatch(0x0100, PBT_APMSUSPEND); // WM_KEYDOWN
    expect(events).toEqual([]);
  });

  test('an unknown power/session code fires nothing', () => {
    const { events, dispatch } = recorder();
    dispatch(WM_POWERBROADCAST, 0x99);
    dispatch(WM_WTSSESSION_CHANGE, 0x1); // WTS_CONSOLE_CONNECT
    expect(events).toEqual([]);
  });

  test('PBT_APMPOWERSTATUSCHANGE fires on a switch only, not at each battery-level step', () => {
    let battery = false;
    const { events, dispatch } = recorder(() => battery);
    battery = true;
    dispatch(WM_POWERBROADCAST, PBT_APMPOWERSTATUSCHANGE);
    dispatch(WM_POWERBROADCAST, PBT_APMPOWERSTATUSCHANGE);
    battery = false;
    dispatch(WM_POWERBROADCAST, PBT_APMPOWERSTATUSCHANGE);
    expect(events).toEqual(['battery', 'ac']);
  });
});

describe('idleSecondsFromTicks / isBatteryFromAcLine', () => {
  test('unsigned wrap and millisecond to second', () => {
    expect(idleSecondsFromTicks(5000, 1000)).toBe(4);
    expect(idleSecondsFromTicks(100, 0xfffffff0)).toBe(
      Math.floor(((100 - 0xfffffff0) >>> 0) / 1000),
    );
  });

  test('AC line 0 is battery, 1 and 255 are not', () => {
    expect(isBatteryFromAcLine(0)).toBe(true);
    expect(isBatteryFromAcLine(1)).toBe(false);
    expect(isBatteryFromAcLine(255)).toBe(false);
  });
});
