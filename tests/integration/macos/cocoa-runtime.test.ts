import { describe, expect, test } from 'bun:test';
import { BunmaskaError } from '../../../src/common/errors';
import { currentPlatform } from '../../../src/common/platform';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';

if (currentPlatform() === 'macos') {
  describe('cocoa() runtime on macOS', () => {
    test('returns the same runtime object across calls (singleton)', () => {
      expect(cocoa()).toBe(cocoa());
    });

    test('selectors.get returns one non-zero selector per name', () => {
      const release = cocoa().selectors.get('release');
      expect(release).not.toBe(0n);
      expect(cocoa().selectors.get('release')).toBe(release);
    });

    test('classes.get resolves Foundation and AppKit classes and throws for an unknown one', () => {
      for (const name of ['NSObject', 'NSString', 'NSWindow']) {
        expect(cocoa().classes.get(name)).not.toBe(0n);
      }
      expect(() => cocoa().classes.get('BunmaskaNonexistentClass_xyzxyz')).toThrow(BunmaskaError);
    });
  });
}
