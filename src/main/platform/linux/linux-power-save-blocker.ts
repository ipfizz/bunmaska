import type { NativeBlocker, PowerSaveBlockerBackend, PowerSaveBlockerType } from '../services';
import { cstr } from '../cstr';
import { loadGlibFFI } from './glib-ffi';
import { readUint32, tuple } from './gvariant';
import { callMethodSync, getSessionBus, linuxFeatureEnabled, replyChild } from './linux-dbus';

// D038: both types map to ScreenSaver idle inhibition on the session bus.
// ponytail: 'prevent-app-suspension' does not block lid or explicit sleep; logind Inhibit('sleep') is the upgrade.

const SS_NAME = 'org.freedesktop.ScreenSaver';
const SS_PATH = '/org/freedesktop/ScreenSaver';
const SS_IFACE = 'org.freedesktop.ScreenSaver';
const INHIBIT = 'Inhibit';
const UNINHIBIT = 'UnInhibit';

const reasonFor = (type: PowerSaveBlockerType): string =>
  type === 'prevent-display-sleep' ? 'Preventing display sleep' : 'Preventing app suspension';

const string = (value: string) => loadGlibFFI().symbols.g_variant_new_string(cstr(value));

const acquire = (type: PowerSaveBlockerType, appName = 'Bunmaska'): NativeBlocker | null => {
  const bus = linuxFeatureEnabled('POWER_BLOCKER') ? getSessionBus() : null;
  if (bus === null) {
    return null;
  }
  const args = tuple(string(appName), string(reasonFor(type)));
  if (args === null) {
    return null;
  }
  return replyChild(
    callMethodSync(bus, SS_NAME, SS_PATH, SS_IFACE, INHIBIT, args),
    'u',
    readUint32,
  );
};

const release = (handle: NativeBlocker): void => {
  const bus = getSessionBus();
  if (bus === null) {
    return;
  }
  const args = tuple(loadGlibFFI().symbols.g_variant_new_uint32(handle as number));
  if (args === null) {
    return;
  }
  const reply = callMethodSync(bus, SS_NAME, SS_PATH, SS_IFACE, UNINHIBIT, args);
  if (reply !== null) {
    loadGlibFFI().symbols.g_variant_unref(reply); // transfer-full, even when empty.
  }
};

export const linuxPowerSaveBlockerBackend: PowerSaveBlockerBackend = { acquire, release };
