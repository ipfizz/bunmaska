import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Pointer } from 'bun:ffi';
import type { PowerEventHandlers, PowerMonitorBackend, SystemIdleState } from '../services';
import { cstr } from '../cstr';
import { loadGlibFFI } from './glib-ffi';
import { lookupValue, readBoolean, readChild, readString, tuple } from './gvariant';
import {
  callMethodSync,
  getSystemBus,
  replyChild,
  type SignalEvent,
  type SignalMatch,
  subscribeSignal,
} from './linux-dbus';

// logind on the system bus (D037). lock-screen/unlock-screen (a Bunmaska extension) follow this
// session's LockedHint: logind's Lock/Unlock signals are only lock requests, and a screen locker
// never sends the matching Unlock, which left 'locked' stuck.
// ponytail: no delay inhibitor, so 'suspend' can land after wake; hold logind Inhibit('sleep', 'delay').

const LOGIN1_NAME = 'org.freedesktop.login1';
const MANAGER_IFACE = 'org.freedesktop.login1.Manager';
const SESSION_IFACE = 'org.freedesktop.login1.Session';
const PROPERTIES_IFACE = 'org.freedesktop.DBus.Properties';
const MANAGER_PATH = '/org/freedesktop/login1';
const PREPARE_FOR_SLEEP = 'PrepareForSleep';
const LOCKED_HINT = 'LockedHint';

export const decodePrepareForSleep = (start: boolean, handlers: PowerEventHandlers): void => {
  if (start) {
    handlers.onSuspend();
  } else {
    handlers.onResume();
  }
};

const readSleepBoolean = (parameters: Pointer): boolean =>
  readChild(parameters, 0, 'b', readBoolean) === true;

const stringArg = (value: string): Pointer | null =>
  loadGlibFFI().symbols.g_variant_new_string(cstr(value));

/** 'auto' also finds the session of an app systemd started outside it; older logind needs ByPID. */
const findSessionPath = (bus: Pointer): string | null => {
  const manager = (method: string, args: Pointer | null): string | null =>
    replyChild(
      callMethodSync(bus, LOGIN1_NAME, MANAGER_PATH, MANAGER_IFACE, method, args),
      'o',
      readString,
    );
  return (
    manager('GetSession', tuple(stringArg('auto'))) ??
    manager('GetSessionByPID', tuple(loadGlibFFI().symbols.g_variant_new_uint32(process.pid)))
  );
};

const readLockedHint = (bus: Pointer, sessionPath: string): boolean | null =>
  replyChild(
    callMethodSync(
      bus,
      LOGIN1_NAME,
      sessionPath,
      PROPERTIES_IFACE,
      'Get',
      tuple(stringArg(SESSION_IFACE), stringArg(LOCKED_HINT)),
    ),
    'v',
    (boxed) => readChild(boxed, 0, 'b', readBoolean),
  );

/** PropertiesChanged is `(sa{sv}as)`; logind sends LockedHint's new value in the dict. */
const changedLockedHint = (parameters: Pointer): boolean | null =>
  readChild(parameters, 1, 'a{sv}', (changed) =>
    lookupValue(changed, LOCKED_HINT, 'b', readBoolean),
  );

const startPowerSourcePoll = (handlers: PowerEventHandlers): void => {
  const poll = powerSourcePoll();
  poll(handlers);
  setInterval(() => poll(handlers), 2_000).unref();
};

export type PowerDbusDeps = {
  getSystemBus: () => Pointer | null;
  subscribeSignal: (conn: Pointer, match: SignalMatch, cb: (e: SignalEvent) => void) => number;
  readSleepBoolean: (parameters: Pointer) => boolean;
  /** This process's logind session object path; null outside one. */
  findSessionPath: (bus: Pointer) => string | null;
  /** The session's LockedHint; null when it cannot be read. */
  readLockedHint: (bus: Pointer, sessionPath: string) => boolean | null;
  /** LockedHint from a PropertiesChanged tuple; null when the signal does not carry it. */
  changedLockedHint: (parameters: Pointer) => boolean | null;
  startPowerSourcePoll: (handlers: PowerEventHandlers) => void;
};

const realDeps: PowerDbusDeps = {
  getSystemBus,
  subscribeSignal,
  readSleepBoolean,
  findSessionPath,
  readLockedHint,
  changedLockedHint,
  startPowerSourcePoll,
};

let locked = false;

/** Subscribes before the first read, so a change in between still arrives. */
const followLockedHint = (bus: Pointer, handlers: PowerEventHandlers, deps: PowerDbusDeps) => {
  const sessionPath = deps.findSessionPath(bus);
  if (sessionPath === null) {
    return;
  }
  const match = {
    sender: LOGIN1_NAME,
    interface: PROPERTIES_IFACE,
    member: 'PropertiesChanged',
    path: sessionPath,
    arg0: SESSION_IFACE,
  };
  deps.subscribeSignal(bus, match, (event) => {
    const hint = deps.changedLockedHint(event.parameters);
    if (hint === null || hint === locked) {
      return;
    }
    locked = hint;
    if (hint) {
      handlers.onLockScreen();
    } else {
      handlers.onUnlockScreen();
    }
  });
  locked = deps.readLockedHint(bus, sessionPath) ?? false;
};

/** Sleep and lock need a system bus; subscriptions and the power-source poll last the process lifetime. */
export const observePowerEvents = (
  handlers: PowerEventHandlers,
  deps: PowerDbusDeps = realDeps,
): void => {
  locked = false;
  deps.startPowerSourcePoll(handlers);
  const bus = deps.getSystemBus();
  if (bus === null) {
    return;
  }
  deps.subscribeSignal(
    bus,
    {
      sender: LOGIN1_NAME,
      interface: MANAGER_IFACE,
      member: PREPARE_FOR_SLEEP,
      path: MANAGER_PATH,
    },
    (event) => decodePrepareForSleep(deps.readSleepBoolean(event.parameters), handlers),
  );
  followLockedHint(bus, handlers, deps);
};

/**
 * One step of the power-source poll. Reading sysfs can wake the embedded controller, so it reads
 * only while someone listens; a switch made while no one listened is not reported later.
 */
export const powerSourcePoll = (
  read: () => boolean = () => readSysfsOnBattery(),
): ((handlers: PowerEventHandlers) => void) => {
  let last: boolean | undefined;
  return (handlers) => {
    if (handlers.wantsPowerSource?.() === false) {
      last = undefined;
      return;
    }
    const onBattery = read();
    if (last !== undefined && onBattery !== last) {
      if (onBattery) {
        handlers.onBattery?.();
      } else {
        handlers.onAc?.();
      }
    }
    last = onBattery;
  };
};

const POWER_SUPPLY_DIR = '/sys/class/power_supply';

const readTrimmed = (path: string): string | undefined => {
  try {
    return readFileSync(path, 'utf8').trim();
  } catch {
    return undefined;
  }
};

/**
 * True when sysfs shows no AC adapter online and a system battery discharging; `dir` is a test
 * seam. A mouse or game pad battery has scope Device and never counts, as in UPower.
 */
export const readSysfsOnBattery = (dir: string = POWER_SUPPLY_DIR): boolean => {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return false;
  }
  let sawAcOnline = false;
  let sawBatteryDischarging = false;
  for (const name of names) {
    const type = readTrimmed(join(dir, name, 'type'));
    if (type === 'Mains' || type === 'USB') {
      if (readTrimmed(join(dir, name, 'online')) === '1') {
        sawAcOnline = true;
      }
    } else if (
      type === 'Battery' &&
      readTrimmed(join(dir, name, 'scope')) !== 'Device' &&
      readTrimmed(join(dir, name, 'status')) === 'Discharging'
    ) {
      sawBatteryDischarging = true;
    }
  }
  return !sawAcOnline && sawBatteryDischarging;
};

// ponytail: idle time is unmeasured; XScreenSaverQueryInfo (X11) or Mutter's IdleMonitor (GNOME).
export const linuxGetSystemIdleTime = (): number => 0;

/** Electron's 'unknown' while the idle time cannot be measured; 'locked' still comes from logind. */
export const linuxGetSystemIdleState = (_idleThreshold: number): SystemIdleState =>
  locked ? 'locked' : 'unknown';

export const linuxPowerMonitorBackend: PowerMonitorBackend = {
  observe: observePowerEvents,
  getSystemIdleTime: linuxGetSystemIdleTime,
  getSystemIdleState: linuxGetSystemIdleState,
  isOnBatteryPower: () => readSysfsOnBattery(),
};
