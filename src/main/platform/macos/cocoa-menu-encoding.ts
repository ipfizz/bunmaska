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

/** Chromium's FixUpWindowsStyleLabel, which Electron's macOS menus apply to every label. */
export const menuTitle = (label: string): string =>
  label.replace(/\(&.\)|&(&?)|\.\.\./gu, (match, ampersand: string | undefined) =>
    match === '...' ? '…' : (ampersand ?? ''),
  );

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

/** Electron's native macOS roles (electron_menu_controller.mm): AppKit routes each up the responder chain (D035). */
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
  front: 'arrangeInFront:',
  startSpeaking: 'startSpeaking:',
  stopSpeaking: 'stopSpeaking:',
  showSubstitutions: 'orderFrontSubstitutionsPanel:',
  toggleSmartQuotes: 'toggleAutomaticQuoteSubstitution:',
  toggleSmartDashes: 'toggleAutomaticDashSubstitution:',
  toggleTextReplacement: 'toggleAutomaticTextReplacement:',
  toggleSpellChecker: 'toggleContinuousSpellChecking:',
  toggleTabBar: 'toggleTabBar:',
  selectNextTab: 'selectNextTab:',
  selectPreviousTab: 'selectPreviousTab:',
  showAllTabs: 'toggleTabOverview:',
  mergeAllWindows: 'mergeAllWindows:',
  moveTabToNewWindow: 'moveTabToNewWindow:',
  clearRecentDocuments: 'clearRecentDocuments:',
};

const lookup = (
  table: Readonly<Record<string, string>>,
  key: string | undefined,
): string | undefined => (key !== undefined && Object.hasOwn(table, key) ? table[key] : undefined);

/** `undefined` for no role, or one Electron runs in JS (reload, the zoom roles, devtools). */
export const roleSelector = (role: string | undefined): string | undefined =>
  lookup(ROLE_SELECTORS, role);

/** NSApp keeps these filled: the open-window list, Help's search field, the Services items. */
const APP_MENU_SETTERS: Readonly<Record<string, string>> = {
  window: 'setWindowsMenu:',
  windowMenu: 'setWindowsMenu:',
  help: 'setHelpMenu:',
  services: 'setServicesMenu:',
};

/** The NSApp setter a role's submenu is handed to, as Electron does. */
export const appMenuSetter = (role: string | undefined): string | undefined =>
  lookup(APP_MENU_SETTERS, role);
