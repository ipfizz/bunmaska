import { describe, expect, test } from 'bun:test';
import {
  appMenuSetter,
  keyEquivalent,
  keyEquivalentModifierMask,
  menuTitle,
  roleSelector,
} from '../../../../../src/main/platform/macos/cocoa-menu-encoding';

const SHIFT = 1n << 17n;
const COMMAND = 1n << 20n;

describe('keyEquivalent', () => {
  test("is the accelerator's key, lowercased, or '' without an accelerator", () => {
    expect(keyEquivalent('CmdOrCtrl+Q')).toBe('q');
    expect(keyEquivalent(undefined)).toBe('');
  });

  test('maps named keys to AppKit key equivalents (NSEvent.h function-key unicodes)', () => {
    const cases: Array<[string, string]> = [
      ['CmdOrCtrl+Plus', '+'],
      ['F1', ''],
      ['F11', ''],
      ['Up', ''],
      ['Right', ''],
      ['Delete', ''],
      ['Backspace', '\b'],
      ['Escape', '\u001b'],
      ['PageDown', ''],
    ];
    expect(cases.map(([accelerator]) => keyEquivalent(accelerator))).toEqual(
      cases.map(([, key]) => key),
    );
  });
});

describe('keyEquivalentModifierMask', () => {
  test("redo's Shift survives, so it does not collapse onto undo (D035)", () => {
    expect(keyEquivalentModifierMask('CommandOrControl+Z') & SHIFT).toBe(0n);
    expect(keyEquivalentModifierMask('Shift+CommandOrControl+Z') & SHIFT).toBe(SHIFT);
  });

  test('a modifier-less accelerator is an explicit empty mask, not AppKit Command', () => {
    expect(keyEquivalentModifierMask('F11')).toBe(0n);
  });

  test('Super lands on Command', () => {
    expect(keyEquivalentModifierMask('Super+K')).toBe(COMMAND);
  });
});

describe('roleSelector', () => {
  test('a native role is its first-responder selector; others have none', () => {
    expect(roleSelector('copy')).toBe('copy:');
    expect(roleSelector('quit')).toBe('terminate:');
    expect(roleSelector('not-a-role')).toBeUndefined();
    expect(roleSelector(undefined)).toBeUndefined();
  });

  test("Electron's other macOS roles map to AppKit's selectors, as electron_menu_controller does", () => {
    expect(roleSelector('front')).toBe('arrangeInFront:');
    expect(roleSelector('startSpeaking')).toBe('startSpeaking:');
    expect(roleSelector('showAllTabs')).toBe('toggleTabOverview:');
    expect(roleSelector('toggleSmartQuotes')).toBe('toggleAutomaticQuoteSubstitution:');
  });

  test('the roles Electron runs in JS on macOS have no selector', () => {
    expect(roleSelector('reload')).toBeUndefined();
    expect(roleSelector('toggleDevTools')).toBeUndefined();
    expect(roleSelector('zoomIn')).toBeUndefined();
  });
});

describe('appMenuSetter', () => {
  test('the Window, Help and Services submenus are handed to NSApp, which keeps them filled', () => {
    expect(appMenuSetter('window')).toBe('setWindowsMenu:');
    expect(appMenuSetter('windowMenu')).toBe('setWindowsMenu:');
    expect(appMenuSetter('help')).toBe('setHelpMenu:');
    expect(appMenuSetter('services')).toBe('setServicesMenu:');
    expect(appMenuSetter('editMenu')).toBeUndefined();
  });
});

describe('menuTitle', () => {
  test("drops Windows '&' mnemonics as Electron's macOS menus do, keeping '&&' as one '&'", () => {
    expect(menuTitle('&File')).toBe('File');
    expect(menuTitle('Fish && Chips')).toBe('Fish & Chips');
    expect(menuTitle('ファイル(&F)')).toBe('ファイル');
  });

  test("turns three dots into an ellipsis, as Chromium's FixUpWindowsStyleLabel does", () => {
    expect(menuTitle('Save &As...')).toBe('Save As\u2026');
  });
});
