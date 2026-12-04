import { FFIType } from 'bun:ffi';
import { dlopen } from '../dlopen';
import { libraryAccessor } from '../library-accessor';

const USER32_DESKTOP_SYMBOLS = {
  // (DWORD flags, BOOL inherit, ACCESS_MASK access) -> HDESK; NULL when the input desktop is
  // one this user may not open, such as the lock screen's.
  OpenInputDesktop: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.u64 },
  // (HANDLE, int index, PVOID info, DWORD bytes, LPDWORD bytesNeeded) -> BOOL
  GetUserObjectInformationW: {
    args: [FFIType.u64, FFIType.i32, FFIType.ptr, FFIType.u32, FFIType.ptr],
    returns: FFIType.i32,
  },
  // (HDESK) -> BOOL
  CloseDesktop: { args: [FFIType.u64], returns: FFIType.i32 },
  // (UINT action, UINT param, PVOID inOut, UINT winIni) -> BOOL
  SystemParametersInfoW: {
    args: [FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32],
    returns: FFIType.i32,
  },
} as const;

/** user32's input-desktop and system-parameter calls, bound apart from the window table. */
export const loadUser32Desktop = libraryAccessor('windows', 'user32 (desktop)', () =>
  dlopen('user32.dll', USER32_DESKTOP_SYMBOLS),
);
