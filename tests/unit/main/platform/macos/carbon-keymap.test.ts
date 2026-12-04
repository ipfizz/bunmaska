import { describe, expect, test } from 'bun:test';
import { parseAccelerator } from '../../../../../src/common/accelerator';
import {
  carbonModifierMask,
  CMD_KEY,
  CONTROL_KEY,
  macVirtualKeyCode,
  OPTION_KEY,
  SHIFT_KEY,
} from '../../../../../src/main/platform/macos/carbon-keymap';

describe('macVirtualKeyCode', () => {
  test('maps Plus to the =/+ key', () => {
    expect(macVirtualKeyCode('Plus')).toBe(macVirtualKeyCode('='));
  });

  test('maps the keypad and Insert keys the parser accepts, past their Carbon gaps', () => {
    const code = (accelerator: string): number | undefined => {
      const parsed = parseAccelerator(accelerator, 'macos');
      return parsed === undefined ? undefined : macVirtualKeyCode(parsed.key);
    };
    // kVK_ANSI_Keypad8 and 9 skip 0x5A, which is kVK_F20.
    expect(code('num8')).toBe(91);
    expect(code('num9')).toBe(92);
    // A PC keyboard's Insert key reaches macOS as kVK_Help.
    expect(code('Insert')).toBe(114);
  });

  test('returns undefined for a key macOS has no code for', () => {
    expect(macVirtualKeyCode('F21')).toBeUndefined();
  });

  test('is case-insensitive on the key label', () => {
    expect(macVirtualKeyCode('a')).toBe(0);
  });
});

describe('carbonModifierMask', () => {
  test('Cmd accelerator on macOS yields the cmdKey mask', () => {
    const parsed = parseAccelerator('CmdOrCtrl+K', 'macos');
    expect(parsed).toBeDefined();
    if (parsed === undefined) {
      throw new Error('unreachable');
    }
    expect(carbonModifierMask(parsed)).toBe(CMD_KEY);
  });

  test('all modifiers OR together', () => {
    const parsed = parseAccelerator('Cmd+Ctrl+Alt+Shift+X', 'macos');
    if (parsed === undefined) {
      throw new Error('unreachable');
    }
    expect(carbonModifierMask(parsed)).toBe(CMD_KEY | CONTROL_KEY | OPTION_KEY | SHIFT_KEY);
  });

  test('Plus implies Shift, as Electron registers it', () => {
    const parsed = parseAccelerator('CmdOrCtrl+Plus', 'macos');
    if (parsed === undefined) {
      throw new Error('unreachable');
    }
    expect(carbonModifierMask(parsed)).toBe(CMD_KEY | SHIFT_KEY);
  });

  test('a bare key yields a zero mask', () => {
    const parsed = parseAccelerator('K', 'macos');
    if (parsed === undefined) {
      throw new Error('unreachable');
    }
    expect(carbonModifierMask(parsed)).toBe(0);
  });
});

test('Super maps to Cmd on macOS, matching Electron', () => {
  const superK = parseAccelerator('Super+K', 'macos');
  const cmdK = parseAccelerator('Cmd+K', 'macos');
  if (superK === undefined || cmdK === undefined) {
    throw new Error('both accelerators must parse');
  }
  // Without this, Super+K registered a bare-K global grab.
  expect(carbonModifierMask(superK)).toBe(carbonModifierMask(cmdK));
  expect(carbonModifierMask(superK)).not.toBe(0);
});
