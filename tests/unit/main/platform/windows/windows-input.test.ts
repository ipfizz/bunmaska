import { describe, expect, test } from 'bun:test';
import {
  heldButtonsAfter,
  inputEventToMessages,
} from '../../../../../src/main/platform/windows/windows-input';

// Win32 message constants mirrored here for readable assertions.
const WM_MOUSEMOVE = 0x0200;
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const WM_RBUTTONDOWN = 0x0204;
const WM_KEYDOWN = 0x0100;
const WM_KEYUP = 0x0101;
const WM_CHAR = 0x0102;

/** The one message an event maps to; `undefined` when it maps to none. */
const message = (...args: Parameters<typeof inputEventToMessages>) => {
  const messages = inputEventToMessages(...args);
  expect(messages.length).toBeLessThanOrEqual(1);
  return messages[0];
};

describe('inputEventToMessages', () => {
  test('packs mouse coordinates into the LPARAM (low word x, high word y)', () => {
    expect(message({ type: 'mouseMove', x: 0x0123, y: 0x0456 })).toEqual({
      message: WM_MOUSEMOVE,
      wParam: 0n,
      lParam: 0x04560123n,
    });
  });

  test("scales the page's DIP coordinates to the view's client pixels", () => {
    expect(message({ type: 'mouseDown', x: 10, y: 21 }, 0, 1.5)?.lParam).toBe((32n << 16n) | 15n);
  });

  test('rounds and masks coordinates to 16-bit words', () => {
    expect(message({ type: 'mouseMove', x: 12.7, y: 8.2 })?.lParam).toBe((8n << 16n) | 13n);
  });

  test('a left mouseDown is WM_LBUTTONDOWN with the MK_LBUTTON wParam', () => {
    const msg = message({ type: 'mouseDown', x: 10, y: 20 });
    expect(msg?.message).toBe(WM_LBUTTONDOWN);
    expect(msg?.wParam).toBe(1n);
  });

  test('the button option selects the right message', () => {
    expect(message({ type: 'mouseDown', x: 1, y: 1, button: 'right' })?.message).toBe(
      WM_RBUTTONDOWN,
    );
  });

  test('a mouseUp holds no buttons (wParam 0)', () => {
    const msg = message({ type: 'mouseUp', x: 5, y: 5 });
    expect(msg?.message).toBe(WM_LBUTTONUP);
    expect(msg?.wParam).toBe(0n);
  });

  test('a mouse message carries every button still held (so a move after mouseDown drags)', () => {
    const left = 0x0001;
    const right = 0x0002;
    expect(message({ type: 'mouseMove', x: 1, y: 1 }, left)?.wParam).toBe(1n);
    expect(message({ type: 'mouseDown', x: 1, y: 1, button: 'right' }, left)?.wParam).toBe(3n);
    expect(message({ type: 'mouseUp', x: 1, y: 1 }, left | right)?.wParam).toBe(2n);
  });

  test('a named key maps to its virtual-key code and scan code (Escape)', () => {
    expect(message({ type: 'keyDown', keyCode: 'Escape' })).toEqual({
      message: WM_KEYDOWN,
      wParam: 0x1bn,
      lParam: 0x00010001n,
    });
    expect(message({ type: 'keyUp', keyCode: 'Escape' })).toEqual({
      message: WM_KEYUP,
      wParam: 0x1bn,
      lParam: 0xc0010001n,
    });
  });

  test('a key carries its US-layout scan code in lParam bits 16-23 (so event.code is set)', () => {
    expect(message({ type: 'keyDown', keyCode: 'a' })?.lParam).toBe(0x001e0001n);
    expect(message({ type: 'keyDown', keyCode: '1' })?.lParam).toBe(0x00020001n);
    expect(message({ type: 'char', keyCode: 'x' })?.lParam).toBe(0x002d0001n);
  });

  test('a navigation-cluster key sets the extended bit (not a numpad key)', () => {
    expect(message({ type: 'keyDown', keyCode: 'Left' })?.lParam).toBe(0x014b0001n);
    expect(message({ type: 'keyUp', keyCode: 'Delete' })?.lParam).toBe(0xc1530001n);
  });

  test('a single letter maps to its VK code, case-insensitively', () => {
    const code = BigInt('A'.charCodeAt(0));
    expect(message({ type: 'keyDown', keyCode: 'a' })?.wParam).toBe(code);
    expect(message({ type: 'keyDown', keyCode: 'A' })?.wParam).toBe(code);
  });

  test('a char event emits WM_CHAR with the character code', () => {
    const msg = message({ type: 'char', keyCode: 'x' });
    expect(msg?.message).toBe(WM_CHAR);
    expect(msg?.wParam).toBe(BigInt('x'.charCodeAt(0)));
  });

  test('a char event for a control-producing named key uses its control code, not its first letter', () => {
    // 'Enter' must type a carriage return (0x0d), NOT 'E' (0x45).
    expect(message({ type: 'char', keyCode: 'Enter' })?.wParam).toBe(0x0dn);
    expect(message({ type: 'char', keyCode: 'Tab' })?.wParam).toBe(0x09n);
    expect(message({ type: 'char', keyCode: 'Space' })?.wParam).toBe(0x20n);
    expect(message({ type: 'char', keyCode: 'Backspace' })?.wParam).toBe(0x08n);
  });

  test('a char event for a non-character named key produces no character (undefined)', () => {
    // Arrows / navigation keys type nothing.
    expect(message({ type: 'char', keyCode: 'Left' })).toBeUndefined();
    expect(message({ type: 'char', keyCode: 'Home' })).toBeUndefined();
    expect(message({ type: 'char', keyCode: 'Delete' })).toBeUndefined();
    expect(message({ type: 'char', keyCode: '' })).toBeUndefined();
  });

  test('an unmapped key is a no-op (undefined)', () => {
    expect(message({ type: 'keyDown', keyCode: 'F13' })).toBeUndefined();
  });

  test("key names are case-insensitive and 'Esc' is Escape, as Electron's accelerators", () => {
    expect(message({ type: 'keyDown', keyCode: 'enter' })?.wParam).toBe(0x0dn);
    expect(message({ type: 'keyDown', keyCode: 'Esc' })?.wParam).toBe(0x1bn);
    expect(message({ type: 'keyUp', keyCode: 'PAGEDOWN' })?.lParam).toBe(0xc1510001n);
    expect(message({ type: 'char', keyCode: 'return' })?.wParam).toBe(0x0dn);
  });

  test('a char event types a character outside the BMP as its surrogate pair', () => {
    expect(
      inputEventToMessages({ type: 'char', keyCode: '\u{1f600}' }).map((m) => [
        m.message,
        m.wParam,
      ]),
    ).toEqual([
      [WM_CHAR, 0xd83dn],
      [WM_CHAR, 0xde00n],
    ]);
  });
});

describe('heldButtonsAfter', () => {
  test('mouseDown adds its button, mouseUp clears it, anything else keeps the set', () => {
    const afterLeft = heldButtonsAfter({ type: 'mouseDown', x: 0, y: 0 }, 0);
    const afterRight = heldButtonsAfter(
      { type: 'mouseDown', x: 0, y: 0, button: 'right' },
      afterLeft,
    );
    expect([afterLeft, afterRight]).toEqual([0x0001, 0x0003]);
    expect(heldButtonsAfter({ type: 'mouseMove', x: 0, y: 0 }, afterRight)).toBe(0x0003);
    expect(heldButtonsAfter({ type: 'mouseUp', x: 0, y: 0 }, afterRight)).toBe(0x0002);
  });
});
