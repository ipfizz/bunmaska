import { describe, expect, test } from 'bun:test';
import { dlopen, FFIType } from 'bun:ffi';
import { currentPlatform } from '../../../src/common/platform';
import { loadKernel32, loadUser32 } from '../../../src/main/platform/windows/win32-ffi';

/** Windows-only: the DLLs open (dlopen throws on any missing symbol) and stay memoised. */
const isWindows = currentPlatform() === 'windows';

describe.skipIf(!isWindows)('Win32 FFI on Windows', () => {
  test('GetModuleHandleW(NULL) returns a non-null module handle', () => {
    const kernel32 = loadKernel32();
    // NULL module name returns the base address of the running executable.
    const hInstance = kernel32.symbols.GetModuleHandleW(null);
    expect(hInstance).not.toBe(0n);
  });

  test('loadUser32 is idempotent (same library handle)', () => {
    expect(loadUser32()).toBe(loadUser32());
  });

  test('loading user32 makes the process per-monitor DPI aware, so no window is stretched', () => {
    loadUser32();
    const { symbols } = dlopen('user32.dll', {
      GetThreadDpiAwarenessContext: { args: [], returns: FFIType.u64 },
      GetAwarenessFromDpiAwarenessContext: { args: [FFIType.u64], returns: FFIType.i32 },
    });
    const DPI_AWARENESS_PER_MONITOR_AWARE = 2;
    expect(
      symbols.GetAwarenessFromDpiAwarenessContext(symbols.GetThreadDpiAwarenessContext()),
    ).toBe(DPI_AWARENESS_PER_MONITOR_AWARE);
  });
});
