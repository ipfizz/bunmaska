import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { getDisplays } from '../../../src/main/platform/linux/gdk-screen';
import { loadGtkFFI } from '../../../src/main/platform/linux/gtk-ffi';

const isLinux = currentPlatform() === 'linux';
const hasDisplay = isLinux && loadGtkFFI().symbols.gtk_init_check() !== 0;

describe.skipIf(!isLinux)('GDK/GIO screen FFI on Linux', () => {
  test.skipIf(!hasDisplay)(
    'getDisplays returns at least one monitor with positive geometry',
    () => {
      const displays = getDisplays();
      expect(displays.length).toBeGreaterThanOrEqual(1);
      for (const d of displays) {
        expect(d.bounds.width).toBeGreaterThan(0);
        expect(d.bounds.height).toBeGreaterThan(0);
        expect(d.scaleFactor).toBeGreaterThanOrEqual(1);
        expect(Number.isFinite(d.scaleFactor)).toBe(true);
        // workArea mirrors bounds on Linux v1 (no GdkMonitor work-area API).
        expect(d.workArea).toEqual(d.bounds);
      }
      // Exactly one display is flagged primary (index 0).
      expect(displays.filter((d) => d.primary).length).toBe(1);
    },
  );
});
