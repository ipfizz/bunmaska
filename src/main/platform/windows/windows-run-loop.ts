import { loadUser32 } from './win32-ffi';

// Never GetMessage or any blocking wait on the Bun thread (D019/D020/D043). The
// system's own modal loops (window move/size, menus) still stall Bun until they end.

const PM_REMOVE = 0x0001;

/**
 * `sizeof(MSG)` on LLP64: `HWND hwnd`(8) + `UINT message`(4) + padding(4) +
 * `WPARAM wParam`(8) + `LPARAM lParam`(8) + `DWORD time`(4) + `POINT pt`(8) +
 * `DWORD lPrivate`(4) = 48 bytes.
 */
const MSG_SIZE = 48;

/** Bounds one tick under a message flood so Bun's own loop is never starved. */
const DRAIN_BUDGET = 256;

/** Build the per-tick drain for every window on this thread; the `MSG` buffer is reused. */
export const createWindowsDrain = (): (() => void) => {
  const user32 = loadUser32();
  const msg = new Uint8Array(MSG_SIZE);
  // Passed as the array, never a ptr() number: the closure must keep msg alive (S09-01).
  return () => {
    let budget = DRAIN_BUDGET;
    while (budget > 0 && user32.symbols.PeekMessageW(msg, 0n, 0, 0, PM_REMOVE) !== 0) {
      budget -= 1;
      user32.symbols.TranslateMessage(msg);
      user32.symbols.DispatchMessageW(msg);
    }
  };
};
