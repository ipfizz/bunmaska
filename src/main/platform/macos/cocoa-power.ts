import { FFIType, JSCallback } from 'bun:ffi';
import {
  distributedNotificationCenter,
  observeNotification,
  workspaceNotificationCenter,
} from './cocoa-notification-observer';
import { idleStateFrom } from '../idle-state';
import type { PowerEventHandlers, PowerMonitorBackend, SystemIdleState } from '../services';
import { addMainRunLoopSource } from './cocoa-run-loop';
import { loadCoreGraphicsFFI } from './core-graphics-ffi';
import { loadIOKitFFI, macosIsOnBatteryPower } from './iokit-ffi';
import { callFromNative } from './objc';

const WILL_SLEEP = 'NSWorkspaceWillSleepNotification';
const DID_WAKE = 'NSWorkspaceDidWakeNotification';
const SCREEN_LOCKED = 'com.apple.screenIsLocked';
const SCREEN_UNLOCKED = 'com.apple.screenIsUnlocked';
const SCREENSAVER_STARTED = 'com.apple.screensaver.didstart';
const SCREENSAVER_STOPPED = 'com.apple.screensaver.didstop';
const K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION = 0;
/** `kCGAnyInputEventType` (~0u). */
const K_CG_ANY_INPUT_EVENT_TYPE = 0xffffffff;

let screenLocked = false;
let screensaverRunning = false;
let lastOnBattery: boolean | undefined;
let powerHandlers: PowerEventHandlers | undefined;
// Never closed: IOKit may call it for the whole process (D022b).
let powerSourceChanged: JSCallback | undefined;

const emitPowerSource = (): void => {
  const onBattery = macosIsOnBatteryPower();
  if (onBattery === lastOnBattery) {
    return;
  }
  lastOnBattery = onBattery;
  if (onBattery) {
    powerHandlers?.onBattery?.();
  } else {
    powerHandlers?.onAc?.();
  }
};

/** IOKit's run-loop source fires on each switch between AC and battery: nothing polls. */
const observePowerSource = (): void => {
  if (powerSourceChanged !== undefined) {
    return;
  }
  powerSourceChanged = new JSCallback(() => callFromNative(undefined, emitPowerSource), {
    args: [FFIType.pointer],
    returns: FFIType.void,
  });
  const source = loadIOKitFFI().symbols.IOPSCreateLimitedPowerNotification(
    powerSourceChanged.ptr,
    null,
  );
  if (source !== null) {
    addMainRunLoopSource(source);
  }
};

/** Sleep, wake, lock, screensaver and power-source observers, for the process lifetime. */
export const observePowerEvents = (handlers: PowerEventHandlers): void => {
  powerHandlers = handlers;
  lastOnBattery = macosIsOnBatteryPower();
  const workspace = workspaceNotificationCenter();
  observeNotification(workspace, WILL_SLEEP, handlers.onSuspend);
  observeNotification(workspace, DID_WAKE, () => {
    handlers.onResume();
    emitPowerSource();
  });
  const distributed = distributedNotificationCenter();
  observeNotification(distributed, SCREEN_LOCKED, () => {
    screenLocked = true;
    handlers.onLockScreen();
  });
  observeNotification(distributed, SCREEN_UNLOCKED, () => {
    screenLocked = false;
    handlers.onUnlockScreen();
  });
  // Chromium's idle state counts a running screensaver as locked (idle_mac.mm).
  observeNotification(distributed, SCREENSAVER_STARTED, () => {
    screensaverRunning = true;
  });
  observeNotification(distributed, SCREENSAVER_STOPPED, () => {
    screensaverRunning = false;
  });
  observePowerSource();
};

export const macosGetSystemIdleTime = (): number => {
  const seconds = loadCoreGraphicsFFI().symbols.CGEventSourceSecondsSinceLastEventType(
    K_CG_EVENT_SOURCE_STATE_COMBINED_SESSION,
    K_CG_ANY_INPUT_EVENT_TYPE,
  );
  return Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
};

export const macosGetSystemIdleState = (idleThreshold: number): SystemIdleState =>
  idleStateFrom(macosGetSystemIdleTime(), idleThreshold, screenLocked || screensaverRunning);

export const macosPowerMonitorBackend: PowerMonitorBackend = {
  observe: observePowerEvents,
  getSystemIdleTime: macosGetSystemIdleTime,
  getSystemIdleState: macosGetSystemIdleState,
  isOnBatteryPower: macosIsOnBatteryPower,
};
