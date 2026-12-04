import { describe, expect, test } from 'bun:test';
import { type Pointer, ptr, read } from 'bun:ffi';
import { FFIError } from '../../../../../src/common/errors';
import {
  fromWide,
  readRect,
  registerWindowClass,
  wideAt,
  wstr,
} from '../../../../../src/main/platform/windows/win32';

describe('wstr', () => {
  test('null-terminates with a UTF-16 (two-byte) NUL', () => {
    const bytes = wstr('hello');
    expect(bytes[bytes.length - 2]).toBe(0);
    expect(bytes[bytes.length - 1]).toBe(0);
  });

  test('encodes ASCII as little-endian UTF-16', () => {
    // 'Hi' -> H=0x48, i=0x69, each a little-endian 16-bit unit, then a 16-bit NUL.
    expect(Array.from(wstr('Hi'))).toEqual([0x48, 0x00, 0x69, 0x00, 0x00, 0x00]);
  });

  test('encodes the empty string as a single two-byte NUL', () => {
    expect(Array.from(wstr(''))).toEqual([0x00, 0x00]);
  });

  test('encodes a BMP non-ASCII character (U+00E9 e-acute)', () => {
    expect(Array.from(wstr('é'))).toEqual([0xe9, 0x00, 0x00, 0x00]);
  });

  test('encodes a surrogate pair (U+1F98A) as two little-endian code units', () => {
    // U+1F98A -> surrogates D83E DD8A -> LE bytes 3E D8 8A DD, then a 16-bit NUL.
    expect(Array.from(wstr('\u{1f98a}'))).toEqual([0x3e, 0xd8, 0x8a, 0xdd, 0x00, 0x00]);
  });

  test('byte length is (code units + 1) * 2', () => {
    expect(wstr('abc')).toHaveLength((3 + 1) * 2);
  });
});

describe('fromWide', () => {
  test('reads a filled buffer up to its first NUL, surrogate pairs included', () => {
    const buffer = new Uint8Array(64);
    buffer.set(wstr('C:\\Größe\\\u{1f98a}.txt'));
    buffer.set(wstr('stale tail'), 40);
    expect(fromWide(buffer)).toBe('C:\\Größe\\\u{1f98a}.txt');
  });

  test('reads all of a buffer that holds no NUL', () => {
    expect(fromWide(Buffer.from('abc', 'utf16le'))).toBe('abc');
  });
});

describe('wideAt', () => {
  test('reads the string at an address up to its NUL, and never past the cap', () => {
    const text = wstr('ImmersiveColorSet');
    expect(wideAt(ptr(text), 64)).toBe('ImmersiveColorSet');
    expect(wideAt(ptr(text), 9)).toBe('Immersive');
    expect(text.length).toBe(36);
  });
});

describe('readRect', () => {
  test('turns a RECT (left, top, right, bottom) at an offset into x/y/width/height', () => {
    const buffer = new Int32Array([7, 7, -30, 110, 220, 330]);
    expect(readRect(ptr(buffer), 8)).toEqual({ x: -30, y: 110, width: 250, height: 220 });
  });
});

describe('registerWindowClass', () => {
  const readWide = (pointer: Pointer): string => {
    let text = '';
    for (let offset = 0; read.u16(pointer, offset) !== 0; offset += 2) {
      text += String.fromCharCode(read.u16(pointer, offset));
    }
    return text;
  };

  test('packs WNDCLASSEXW: cbSize, proc@8, instance@24, icon@32, cursor@40, brush@48, name@64, small icon@72', () => {
    let packed: unknown[] = [];
    registerWindowClass(
      {
        RegisterClassExW: (wc: Pointer) => {
          packed = [
            read.u32(wc, 0),
            read.u64(wc, 8),
            read.u64(wc, 24),
            read.u64(wc, 32),
            read.u64(wc, 40),
            read.u64(wc, 48),
            readWide(read.ptr(wc, 64) as Pointer),
            read.u64(wc, 72),
          ];
          return 1;
        },
      },
      'BunmaskaTest',
      0x1111n,
      0x2222n,
      { cursor: 0x3333n, background: 0x4444n, icon: 0x5555n, smallIcon: 0x6666n },
    );
    expect(packed).toEqual([
      80,
      0x1111n,
      0x2222n,
      0x5555n,
      0x3333n,
      0x4444n,
      'BunmaskaTest',
      0x6666n,
    ]);
  });

  test('throws FFIError when RegisterClassExW returns 0', () => {
    expect(() => registerWindowClass({ RegisterClassExW: () => 0 }, 'Bad', 1n, 2n)).toThrow(
      FFIError,
    );
  });
});
