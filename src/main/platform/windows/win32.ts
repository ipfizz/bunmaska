// Every Win32 handle (HWND, HMENU, HINSTANCE, ...) is a `bigint` declared `u64`, never
// `ptr`: pseudo-handles and sentinels such as (HWND)-1 exceed 2^53 and a Bun Pointer
// truncates them (the D029 hazard). Only real buffers (structs, strings) go through ptr().

import { type Pointer, ptr, read } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import type { Rect } from '../native';

/** A NUL-terminated UTF-16LE `LPCWSTR`; the caller keeps it alive across the call. */
export const wstr = (input: string): Uint8Array => Buffer.from(`${input}\0`, 'utf16le');

const utf16 = new TextDecoder('utf-16le');

/** The UTF-16LE text a native call wrote into `bytes`, up to its first NUL. */
export const fromWide = (bytes: Uint8Array): string => {
  const text = utf16.decode(bytes);
  const end = text.indexOf('\0');
  return end < 0 ? text : text.slice(0, end);
};

/** A NUL-terminated wide string a native caller passed by address, at most `maxChars` of it. */
export const wideAt = (pointer: Pointer, maxChars: number): string => {
  let text = '';
  for (let at = 0; at < maxChars * 2; at += 2) {
    const unit = read.u16(pointer, at);
    if (unit === 0) {
      break;
    }
    text += String.fromCharCode(unit);
  }
  return text;
};

/** Read a native `RECT` (left, top, right, bottom as LONGs) at `offset` as a {@link Rect}. */
export const readRect = (pointer: Pointer, offset: number): Rect => {
  const left = read.i32(pointer, offset);
  const top = read.i32(pointer, offset + 4);
  return {
    x: left,
    y: top,
    width: read.i32(pointer, offset + 8) - left,
    height: read.i32(pointer, offset + 12) - top,
  };
};

const WNDCLASSEXW_SIZE = 80;

/** `HBRUSH (COLOR_WINDOW + 1)`: the system window colour, so an exposed area is never garbage. */
export const WINDOW_COLOR_BRUSH = 6n;

/** A class's optional handles; each 0 (none) by default. */
export type WindowClassHandles = {
  readonly cursor?: bigint;
  readonly background?: bigint;
  readonly icon?: bigint;
  readonly smallIcon?: bigint;
};

/** Register a window class, throwing `FFIError` on failure; the name is copied into an atom. */
export const registerWindowClass = (
  user32: { readonly RegisterClassExW: (wc: Pointer) => number },
  name: string,
  wndProc: bigint,
  hInstance: bigint,
  handles: WindowClassHandles = {},
): void => {
  const wc = new Uint8Array(WNDCLASSEXW_SIZE);
  const dv = new DataView(wc.buffer);
  dv.setUint32(0, WNDCLASSEXW_SIZE, true); // cbSize
  dv.setBigUint64(8, wndProc, true); // lpfnWndProc
  dv.setBigUint64(24, hInstance, true); // hInstance
  dv.setBigUint64(32, handles.icon ?? 0n, true); // hIcon
  dv.setBigUint64(40, handles.cursor ?? 0n, true); // hCursor
  dv.setBigUint64(48, handles.background ?? 0n, true); // hbrBackground
  const className = wstr(name);
  // Only the struct holds this pointer, so nothing else keeps the name alive through the call.
  liveClassNames.add(className);
  dv.setBigUint64(64, BigInt(ptr(className)), true); // lpszClassName
  dv.setBigUint64(72, handles.smallIcon ?? 0n, true); // hIconSm
  if (user32.RegisterClassExW(ptr(wc)) === 0) {
    throw new FFIError(`RegisterClassExW failed for ${name}`);
  }
};

/** Class names registered this process; Windows copies each one, so a handful stay referenced. */
const liveClassNames = new Set<Uint8Array>();

/** A native `RECT` at `offset` of a view built BEFORE the native call wrote into its array. */
export const readRectView = (view: DataView, offset: number): Rect => {
  const left = view.getInt32(offset, true);
  const top = view.getInt32(offset + 4, true);
  return {
    x: left,
    y: top,
    width: view.getInt32(offset + 8, true) - left,
    height: view.getInt32(offset + 12, true) - top,
  };
};
