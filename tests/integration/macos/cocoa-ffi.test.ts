import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { cstr } from '../../../src/main/platform/cstr';
import { loadCocoaFFI } from '../../../src/main/platform/macos/cocoa-ffi';

if (currentPlatform() === 'macos') {
  describe('Cocoa FFI on macOS', () => {
    test('loadCocoaFFI opens the libraries once', () => {
      expect(loadCocoaFFI()).toBe(loadCocoaFFI());
    });

    test('sel_registerName returns one non-null selector per name', () => {
      const lib = loadCocoaFFI();
      const release = lib.symbols.sel_registerName(cstr('release'));
      expect(release).not.toBe(0n);
      expect(lib.symbols.sel_registerName(cstr('release'))).toBe(release);
    });

    test('objc_getClass resolves Foundation and AppKit classes, and 0n for an unknown name', () => {
      const { symbols } = loadCocoaFFI();
      for (const name of ['NSObject', 'NSString', 'NSWindow', 'NSApplication']) {
        expect(symbols.objc_getClass(cstr(name))).not.toBe(0n);
      }
      expect(symbols.objc_getClass(cstr('BunmaskaNonexistentClass_xyzxyz'))).toBe(0n);
    });
  });
}
