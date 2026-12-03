import { createLogger } from '../../../common/logger';
import { idleStateFrom } from '../idle-state';
import { createPowerSourceLatch } from '../power-source';
import type { PowerEventHandlers, PowerMonitorBackend, SystemIdleState } from '../services';
import { fromWide } from './win32';
import { loadUser32Desktop } from './win32-desktop-ffi';
import { loadKernel32, loadUser32 } from './win32-ffi';
import { loadWtsapi32, NOTIFY_FOR_THIS_SESSION } from './win32-wts-ffi';
import { createMessageWindow, type MessageWindow } from './windows-message-window';

// WM_POWERBROADCAST is broadcast to top-level windows only, hence the hidden message window.

const log = createLogger('windows-power-monitor');

export const WM_POWERBROADCAST = 0x0218;
export const WM_WTSSESSION_CHANGE = 0x02b1;

const PBT_APMSUSPEND = 0x0004;
// Sent on every resume; a user-initiated wake also sends PBT_APMRESUMESUSPEND after
// it, which is ignored so 'resume' fires once (as Chromium does).
const PBT_APMRESUMEAUTOMATIC = 0x0012;
const PBT_APMPOWERSTATUSCHANGE = 0x000a;

const LASTINPUTINFO_SIZE = 8;
const SYSTEM_POWER_STATUS_SIZE = 12;
const AC_LINE_OFFLINE = 0;

const WTS_SESSION_LOCK = 0x7;
const WTS_SESSION_UNLOCK = 0x8;

const UOI_NAME = 2;
const DESKTOP_NAME_BYTES = 512;
const SPI_GETSCREENSAVERRUNNING = 0x0072;

/**
 * Routes a power/session message (`wParam` is the event code) to its handler. The power source
 * is read now as the first reading: PBT_APMPOWERSTATUSCHANGE also repeats at battery-level steps.
 */
export const powerMessageDispatcher = (
  handlers: PowerEventHandlers,
  onBattery: () => boolean = windowsIsOnBatteryPower,
): ((message: number, wParam: number) => void) => {
  const powerSource = createPowerSourceLatch();
  powerSource.report(onBattery(), handlers);
  return (message, wParam) => {
    if (message === WM_POWERBROADCAST) {
      if (wParam === PBT_APMSUSPEND) {
        handlers.onSuspend();
      } else if (wParam === PBT_APMRESUMEAUTOMATIC) {
        handlers.onResume();
      } else if (wParam === PBT_APMPOWERSTATUSCHANGE) {
        powerSource.report(onBattery(), handlers);
      }
      return;
    }
    if (message === WM_WTSSESSION_CHANGE) {
      if (wParam === WTS_SESSION_LOCK) {
        handlers.onLockScreen();
      } else if (wParam === WTS_SESSION_UNLOCK) {
        handlers.onUnlockScreen();
      }
    }
  };
};

/** Unsigned 32-bit tick delta, wrapping every ~49 days. Pure. */
export const idleSecondsFromTicks = (now: number, lastInput: number): number =>
  Math.floor(((now - lastInput) >>> 0) / 1000);

/** `ACLineStatus` 0 = battery, 1 = AC, 255 = unknown (treated as AC). Pure. */
export const isBatteryFromAcLine = (acLineStatus: number): boolean =>
  acLineStatus === AC_LINE_OFFLINE;

export const windowsGetSystemIdleTime = (): number => {
  const info = new Uint32Array([LASTINPUTINFO_SIZE, 0]); // cbSize, dwTime
  if (loadUser32().symbols.GetLastInputInfo(info) === 0) {
    return 0;
  }
  return idleSecondsFromTicks(loadKernel32().symbols.GetTickCount(), info[1] ?? 0);
};

export const windowsIsOnBatteryPower = (): boolean => {
  const status = new Uint8Array(SYSTEM_POWER_STATUS_SIZE);
  if (loadKernel32().symbols.GetSystemPowerStatus(status) === 0) {
    return false;
  }
  return isBatteryFromAcLine(status[0] ?? 255);
};

/**
 * Asked each time, as Chromium does (idle_win.cc), so a lock the WTS listener missed still
 * counts: locked unless the input desktop is the user's own "Default" (the lock screen's will
 * not even open) and no screensaver runs.
 */
export const windowsSessionLocked = (desktop = loadUser32Desktop().symbols): boolean => {
  let locked = true;
  const handle = desktop.OpenInputDesktop(0, 0, 0);
  if (handle !== 0n) {
    const name = new Uint8Array(DESKTOP_NAME_BYTES);
    const needed = new Uint32Array(1);
    if (desktop.GetUserObjectInformationW(handle, UOI_NAME, name, name.length, needed) !== 0) {
      locked = fromWide(name).toLowerCase() !== 'default';
    }
    desktop.CloseDesktop(handle);
  }
  const screensaver = new Int32Array(1);
  desktop.SystemParametersInfoW(SPI_GETSCREENSAVERRUNNING, 0, screensaver, 0);
  return locked || screensaver[0] !== 0;
};

export const windowsGetSystemIdleState = (idleThreshold: number): SystemIdleState =>
  idleStateFrom(windowsGetSystemIdleTime(), idleThreshold, windowsSessionLocked());

/** Lives for the process; never torn down. */
let observerWindow: MessageWindow | undefined;

/** Deliver power and lock/unlock events to `handlers`; a WTS failure loses only lock/unlock. */
export const observePowerEvents = (handlers: PowerEventHandlers): void => {
  if (observerWindow !== undefined) {
    return;
  }
  const dispatch = powerMessageDispatcher(handlers);
  observerWindow = createMessageWindow((message, wParam) => dispatch(message, Number(wParam)));
  let registered = false;
  try {
    registered =
      loadWtsapi32().symbols.WTSRegisterSessionNotification(
        observerWindow.hwnd,
        NOTIFY_FOR_THIS_SESSION,
      ) !== 0;
  } catch {
    // wtsapi32 is missing; handled as a failed registration below.
  }
  if (!registered) {
    // ponytail: no retry, so an early-logon failure loses lock/unlock until restart
    log.warn('lock-screen/unlock-screen unavailable: WTSRegisterSessionNotification failed');
  }
};

export const windowsPowerMonitorBackend: PowerMonitorBackend = {
  observe: observePowerEvents,
  getSystemIdleTime: windowsGetSystemIdleTime,
  getSystemIdleState: windowsGetSystemIdleState,
  isOnBatteryPower: windowsIsOnBatteryPower,
};
