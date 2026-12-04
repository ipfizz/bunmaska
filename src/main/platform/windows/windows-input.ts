import type { MouseButton, NativeInputEvent } from '../native';
import { loadUser32 } from './win32-ffi';

// Win32 messages to the WKView's HWND become engine-level events with `isTrusted === true`,
// which a script-dispatched `element.click()` cannot produce.

const WM_MOUSEMOVE = 0x0200;
const WM_LBUTTONDOWN = 0x0201;
const WM_LBUTTONUP = 0x0202;
const WM_RBUTTONDOWN = 0x0204;
const WM_RBUTTONUP = 0x0205;
const WM_MBUTTONDOWN = 0x0207;
const WM_MBUTTONUP = 0x0208;
const WM_KEYDOWN = 0x0100;
const WM_KEYUP = 0x0101;
const WM_CHAR = 0x0102;

/** MK_* WPARAM bits: which buttons are down. */
const MK_LBUTTON = 0x0001;
const MK_RBUTTON = 0x0002;
const MK_MBUTTON = 0x0010;

/** Key-up LPARAM flags: bit 30 (was down) + bit 31 (transition). */
const KEYUP_FLAGS = 0xc0000000n;

/** A single Win32 window message to post: `(message, wParam, lParam)`. */
export type WindowMessage = {
  readonly message: number;
  readonly wParam: bigint;
  readonly lParam: bigint;
};

/** Pack a client (x, y) into a Win32 mouse-message LPARAM (low word x, high word y). */
const mouseLParam = (x: number, y: number): bigint =>
  (BigInt(Math.round(y) & 0xffff) << 16n) | BigInt(Math.round(x) & 0xffff);

/** The *BUTTONDOWN message + its pressed-button WPARAM bit for a mouse button. */
const buttonDown = (button: MouseButton): { readonly message: number; readonly mk: number } => {
  switch (button) {
    case 'right':
      return { message: WM_RBUTTONDOWN, mk: MK_RBUTTON };
    case 'middle':
      return { message: WM_MBUTTONDOWN, mk: MK_MBUTTON };
    default:
      return { message: WM_LBUTTONDOWN, mk: MK_LBUTTON };
  }
};

/** The *BUTTONUP message for a mouse button. */
const buttonUp = (button: MouseButton): number => {
  switch (button) {
    case 'right':
      return WM_RBUTTONUP;
    case 'middle':
      return WM_MBUTTONUP;
    default:
      return WM_LBUTTONUP;
  }
};

/** Named keys whose VK code IS the character they type (WM_CHAR-producing). */
const CHAR_PRODUCING_VK = new Set<number>([0x08, 0x09, 0x0d, 0x1b, 0x20]); // BS, Tab, Enter, Esc, Space

/**
 * Win32 virtual-key code + US-layout set-1 scan code for the keys we map by Electron key name,
 * keyed in lower case: Electron's accelerator names are case-insensitive.
 */
const NAMED_KEYS = new Map<string, readonly [vk: number, scan: number]>([
  ['backspace', [0x08, 0x0e]],
  ['tab', [0x09, 0x0f]],
  ['enter', [0x0d, 0x1c]],
  ['return', [0x0d, 0x1c]],
  ['escape', [0x1b, 0x01]],
  ['esc', [0x1b, 0x01]],
  ['space', [0x20, 0x39]],
  ['pageup', [0x21, 0x49]],
  ['pagedown', [0x22, 0x51]],
  ['end', [0x23, 0x4f]],
  ['home', [0x24, 0x47]],
  ['left', [0x25, 0x4b]],
  ['up', [0x26, 0x48]],
  ['right', [0x27, 0x4d]],
  ['down', [0x28, 0x50]],
  ['delete', [0x2e, 0x53]],
]);

const namedKey = (keyCode: string): number | undefined =>
  keyCode.length > 1 ? NAMED_KEYS.get(keyCode.toLowerCase())?.[0] : undefined;

/** Scan code by VK. US layout on purpose: Electron derives `event.code` from the US layout too. */
const SCAN_CODES = new Map<number, number>([
  ...NAMED_KEYS.values(),
  ...(
    [
      ['1234567890', 0x02],
      ['QWERTYUIOP', 0x10],
      ['ASDFGHJKL', 0x1e],
      ['ZXCVBNM', 0x2c],
    ] as const
  ).flatMap(([row, first]) => [...row].map((c, i) => [c.charCodeAt(0), first + i] as const)),
]);

/** PgUp..Down and Delete: without KF_EXTENDED WebKit reports them as numpad keys. */
const isExtendedKey = (vk: number): boolean => (vk >= 0x21 && vk <= 0x28) || vk === 0x2e;

/** Key-message LPARAM: repeat count 1, scan code in bits 16-23, KF_EXTENDED in bit 24. */
const keyLParam = (vk: number, flags = 0n): bigint =>
  flags | 1n | (BigInt(SCAN_CODES.get(vk) ?? 0) << 16n) | (isExtendedKey(vk) ? 1n << 24n : 0n);

/** Electron `keyCode` to Win32 VK: a named key, or an ASCII letter/digit (its codepoint is its VK). */
const virtualKey = (keyCode: string): number | undefined => {
  const named = namedKey(keyCode);
  if (named !== undefined) {
    return named;
  }
  if (keyCode.length === 1) {
    const code = keyCode.toUpperCase().charCodeAt(0);
    const isDigit = code >= 0x30 && code <= 0x39;
    const isLetter = code >= 0x41 && code <= 0x5a;
    if (isDigit || isLetter) {
      return code;
    }
  }
  return undefined;
};

/** The MK_* button bits still down after `event`: mouseDown adds its button, mouseUp clears it. */
export const heldButtonsAfter = (event: NativeInputEvent, held: number): number => {
  if (event.type !== 'mouseDown' && event.type !== 'mouseUp') {
    return held;
  }
  const { mk } = buttonDown(event.button ?? 'left');
  return event.type === 'mouseDown' ? held | mk : held & ~mk;
};

/**
 * The UTF-16 units a `char` types: a named key's control code (Enter -> CR) or none (arrows),
 * else the one character itself, never the first letter of a key NAME.
 */
const typedUnits = (keyCode: string): number[] => {
  const named = namedKey(keyCode);
  if (named !== undefined) {
    return CHAR_PRODUCING_VK.has(named) ? [named] : [];
  }
  // One code point: an emoji is two UTF-16 units, each its own WM_CHAR.
  return [...keyCode].length === 1
    ? Array.from({ length: keyCode.length }, (_, i) => keyCode.charCodeAt(i))
    : [];
};

/**
 * Map a synthesized {@link NativeInputEvent} to the Win32 window messages that deliver it, none
 * for a key we do not map (a lenient no-op, matching Electron). `held` is the MK_* set down
 * before the event; `scale` turns the page's DIP coordinates into client pixels. Pure.
 */
export const inputEventToMessages = (
  event: NativeInputEvent,
  held = 0,
  scale = 1,
): WindowMessage[] => {
  switch (event.type) {
    case 'mouseMove':
      return [
        {
          message: WM_MOUSEMOVE,
          wParam: BigInt(held),
          lParam: mouseLParam(event.x * scale, event.y * scale),
        },
      ];
    case 'mouseDown':
      return [
        {
          message: buttonDown(event.button ?? 'left').message,
          wParam: BigInt(heldButtonsAfter(event, held)),
          lParam: mouseLParam(event.x * scale, event.y * scale),
        },
      ];
    case 'mouseUp':
      return [
        {
          message: buttonUp(event.button ?? 'left'),
          wParam: BigInt(heldButtonsAfter(event, held)),
          lParam: mouseLParam(event.x * scale, event.y * scale),
        },
      ];
    case 'char': {
      const lParam = keyLParam(virtualKey(event.keyCode) ?? 0);
      return typedUnits(event.keyCode).map((unit) => ({
        message: WM_CHAR,
        wParam: BigInt(unit),
        lParam,
      }));
    }
    case 'keyDown': {
      const vk = virtualKey(event.keyCode);
      return vk === undefined
        ? []
        : [{ message: WM_KEYDOWN, wParam: BigInt(vk), lParam: keyLParam(vk) }];
    }
    case 'keyUp': {
      const vk = virtualKey(event.keyCode);
      return vk === undefined
        ? []
        : [{ message: WM_KEYUP, wParam: BigInt(vk), lParam: keyLParam(vk, KEYUP_FLAGS) }];
    }
    default:
      return [];
  }
};

const KEYBOARD_MESSAGES = new Set<number>([WM_KEYDOWN, WM_KEYUP, WM_CHAR]);

/**
 * Deliver a synthesized event to a WKView's `hwnd` as a trusted DOM event; `held` and `scale`
 * as {@link inputEventToMessages}. Keyboard messages must be SENT, never POSTed: the pump's
 * `TranslateMessage` would synthesize a second WM_CHAR from the real keyboard state,
 * doubling the typed text. Modifier state comes from the physical keyboard, and a
 * synthesized hover ends at once while the real cursor is outside the view (TME_LEAVE).
 */
export const deliverWindowsInputEvent = (
  hwnd: bigint,
  event: NativeInputEvent,
  held: number,
  scale: number,
): void => {
  const user32 = loadUser32().symbols;
  for (const msg of inputEventToMessages(event, held, scale)) {
    if (KEYBOARD_MESSAGES.has(msg.message)) {
      user32.SendMessageW(hwnd, msg.message, msg.wParam, msg.lParam);
    } else {
      user32.PostMessageW(hwnd, msg.message, msg.wParam, msg.lParam);
    }
  }
};
