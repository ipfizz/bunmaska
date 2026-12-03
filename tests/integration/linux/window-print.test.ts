import { FFIType, JSCallback, type Pointer } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import { dlopenLinux } from '../../../src/main/platform/linux/glib-ffi';
import { createLinuxApplication } from '../../../src/main/platform/linux/linux-backend';
import { pumpUntil } from '../../helpers/gtk-pump';
import { gtkProbe, gtkToplevels } from '../../helpers/gtk-window';
import { requireGtkDisplay } from '../../helpers/require-gtk-display';

const loadGlibSources = () =>
  dlopenLinux('libglib-2.0.so.0', {
    // (interval_ms, GSourceFunc, data) -> source id
    g_timeout_add: { args: [FFIType.u32, FFIType.pointer, FFIType.pointer], returns: FFIType.u32 },
    g_source_remove: { args: [FFIType.u32], returns: FFIType.i32 },
  });

/**
 * Closes every window not in `existing` after `ms`, from a GLib source: it fires inside the nested
 * loop of a modal GTK dialog, where Bun's timers stall, so a dialog fails the test, not hangs it.
 */
const closeNewWindowsAfter = (existing: ReadonlySet<Pointer>, ms: number) => {
  let closed = 0;
  let fired = false;
  const callback = new JSCallback(
    (): number => {
      fired = true;
      for (const window of gtkToplevels()) {
        if (!existing.has(window)) {
          gtkProbe().gtk_window_close(window);
          closed += 1;
        }
      }
      return 0;
    },
    { args: ['ptr'], returns: 'i32' },
  );
  const source = loadGlibSources().symbols.g_timeout_add(ms, callback.ptr, null);
  return {
    closed: () => closed,
    dispose: () => {
      if (!fired) {
        loadGlibSources().symbols.g_source_remove(source);
      }
      setTimeout(() => callback.close(), 0);
    },
  };
};

describe.skipIf(process.platform !== 'linux')("a page's window.print()", () => {
  test("returns at once without GTK's print dialog, which would hold the main thread", async () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({ width: 300, height: 200, title: 'Print Page', show: true });
    try {
      let loaded = false;
      window.webContents.onNavigation((event) => {
        loaded ||= event.type === 'did-finish-load';
      });
      window.webContents.loadHTML('<!doctype html><p>print me</p>', 'about:blank');
      await pumpUntil(() => loaded, 20_000);
      expect(loaded).toBe(true);
      const guard = closeNewWindowsAfter(new Set(gtkToplevels()), 3000);
      try {
        const returned = await window.webContents.executeJavaScript('window.print(); "returned"');

        expect(returned).toBe('returned');
        expect(guard.closed()).toBe(0);
      } finally {
        guard.dispose();
      }
    } finally {
      window.close();
      app.quit();
    }
  });
});
