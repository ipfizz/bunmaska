import { describe, expect, test } from 'bun:test';
import {
  keyEquivalent,
  keyEquivalentModifierMask,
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
});
