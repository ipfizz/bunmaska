import { ptr } from 'bun:ffi';
import type { NativeBlocker, PowerSaveBlockerBackend, PowerSaveBlockerType } from '../services';
import { nsString } from './cocoa-foundation';
import { loadIOKitFFI } from './iokit-ffi';

const K_IOPM_ASSERTION_LEVEL_ON = 255;
const K_IO_RETURN_SUCCESS = 0;

const ASSERTION_TYPE: Record<PowerSaveBlockerType, string> = {
  'prevent-app-suspension': 'PreventUserIdleSystemSleep',
  'prevent-display-sleep': 'PreventUserIdleDisplaySleep',
};

/** Human-readable assertion name shown by `pmset -g assertions`. */
const ASSERTION_NAME = 'Bunmaska powerSaveBlocker';

/** The new assertion's `IOPMAssertionID`, or null on failure. */
const acquire = (type: PowerSaveBlockerType): NativeBlocker | null => {
  const iokit = loadIOKitFFI();
  const outId = new Uint32Array(1);
  const status = iokit.symbols.IOPMAssertionCreateWithName(
    nsString(ASSERTION_TYPE[type]), // toll-free CFStringRef
    K_IOPM_ASSERTION_LEVEL_ON,
    nsString(ASSERTION_NAME),
    ptr(outId),
  );
  if (status !== K_IO_RETURN_SUCCESS) {
    return null;
  }
  return outId[0] ?? null; // the IOPMAssertionID (uint32; a success is never 0)
};

/** Release the assertion. Best-effort; a bad id just returns a non-zero IOReturn. */
const release = (handle: NativeBlocker): void => {
  loadIOKitFFI().symbols.IOPMAssertionRelease(handle as number);
};

export const cocoaPowerSaveBlockerBackend: PowerSaveBlockerBackend = { acquire, release };
