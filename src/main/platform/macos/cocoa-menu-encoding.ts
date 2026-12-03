import { parseAccelerator } from '../../../common/accelerator';

// How a backend-neutral menu spec maps onto AppKit. Pure: no FFI.

/** AppKit key equivalents for named keys; `\uf7xx` are NSEvent.h's function-key unicodes. */
const MAC_NAMED_KEYS = new Map([
  ['Plus', '+'],
  ['Space', ' '],
  ['Tab', '\t'],
  ['Return', '\r'],
  ['Escape', '\u001b'],
  ['Backspace', '\b'],
  ['Insert', ''],
  ['Delete', ''],
  ['Up', ''],
  ['Down', ''],
  ['Left', ''],
  ['Right', ''],
  ['Home', ''],
  ['End', ''],
  ['PageUp', ''],
  ['PageDown', ''],
]);

/** `'CmdOrCtrl+Q'` is `'q'`; `''` when AppKit has no key equivalent for the key. */
export const keyEquivalent = (accelerator: string | undefined): string => {
  const key = accelerator ? parseAccelerator(accelerator, 'macos')?.key : undefined;
  if (key === undefined) {
    return '';
  }
  if (key.length === 1) {
    return key.toLowerCase();
  }
  if (/^F\d+$/.test(key)) {
    return String.fromCharCode(0xf704 + Number(key.slice(1)) - 1); // NSF1FunctionKey + n - 1
  }
  return MAC_NAMED_KEYS.get(key) ?? '';
};

// NSEventModifierFlags modifier bits.
const NS_SHIFT = 1n << 17n;
const NS_CONTROL = 1n << 18n;
const NS_OPTION = 1n << 19n;
const NS_COMMAND = 1n << 20n;

/**
 * The accelerator's modifiers as `NSEventModifierFlags`. Without it AppKit assumes
 * Command only, so redo's `Shift+Cmd+Z` collapses onto undo (D035).
 */
export const keyEquivalentModifierMask = (accelerator: string | undefined): bigint => {
  const parsed = accelerator ? parseAccelerator(accelerator, 'macos') : undefined;
  if (parsed === undefined) {
    return 0n;
  }
  return (
    (parsed.shift ? NS_SHIFT : 0n) |
    (parsed.ctrl ? NS_CONTROL : 0n) |
    (parsed.alt ? NS_OPTION : 0n) |
    (parsed.meta || parsed.super ? NS_COMMAND : 0n)
  );
};

/** Electron's native macOS roles: the first-responder selector AppKit routes each through (D035). */
const ROLE_SELECTORS: Readonly<Record<string, string>> = {
  undo: 'undo:',
  redo: 'redo:',
  cut: 'cut:',
  copy: 'copy:',
  paste: 'paste:',
  pasteAndMatchStyle: 'pasteAndMatchStyle:',
  delete: 'delete:',
  selectAll: 'selectAll:',
  minimize: 'performMiniaturize:',
  close: 'performClose:',
  zoom: 'performZoom:',
  quit: 'terminate:',
  togglefullscreen: 'toggleFullScreen:',
  about: 'orderFrontStandardAboutPanel:',
  hide: 'hide:',
  hideOthers: 'hideOtherApplications:',
  unhide: 'unhideAllApplications:',
};

/** `undefined` for no role, or one AppKit has no selector for. */
export const roleSelector = (role: string | undefined): string | undefined =>
  role !== undefined && Object.hasOwn(ROLE_SELECTORS, role) ? ROLE_SELECTORS[role] : undefined;
