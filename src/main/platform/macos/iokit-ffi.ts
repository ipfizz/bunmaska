import { FFIType } from 'bun:ffi';
import { dlopen } from '../dlopen';
import { libraryAccessor } from '../library-accessor';

// IOPM* calls are synchronous Mach round-trips to powerd; no run loop needed (D038).

const IOKIT_PATH = '/System/Library/Frameworks/IOKit.framework/IOKit';

export const loadIOKitFFI = libraryAccessor('macos', 'IOKit', () =>
  dlopen(IOKIT_PATH, {
    // (assertionType:CFStringRef[u64], level:IOPMAssertionLevel[u32], name:CFStringRef[u64],
    //  outID:IOPMAssertionID*[ptr]) -> IOReturn[i32].
    IOPMAssertionCreateWithName: {
      args: [FFIType.u64, FFIType.u32, FFIType.u64, FFIType.pointer],
      returns: FFIType.i32,
    },
    // (assertionID:IOPMAssertionID[u32]) -> IOReturn[i32].
    IOPMAssertionRelease: { args: [FFIType.u32], returns: FFIType.i32 },
    // () -> bool: false on battery or UPS power, where the time remaining is limited.
    IOPSDrawingUnlimitedPower: { args: [], returns: FFIType.u8 },
    // (callback:void (*)(void *context), context) -> CFRunLoopSourceRef, +1, fired on each switch
    // between limited and unlimited power.
    IOPSCreateLimitedPowerNotification: {
      args: [FFIType.pointer, FFIType.pointer],
      returns: FFIType.pointer,
    },
  }),
);

/** True when IOKit says the Mac runs on a battery (or a UPS), not on external power. */
export const macosIsOnBatteryPower = (): boolean =>
  loadIOKitFFI().symbols.IOPSDrawingUnlimitedPower() === 0;
