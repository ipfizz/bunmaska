import { FFIType, type Pointer } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import { dlopenLinux } from '../../../src/main/platform/linux/glib-ffi';
import { resetCurrentAppMenuForTesting } from '../../../src/main/platform/linux/gtk-menu';
import { createLinuxApplication } from '../../../src/main/platform/linux/linux-backend';
import type { NativeWindow } from '../../../src/main/platform/native';
import { pump, pumpUntil } from '../../helpers/gtk-pump';
import {
  closeXClient,
  openXClient,
  requireGtkWindow,
  x11Geometry,
  x11WindowOf,
} from '../../helpers/gtk-window';
import { requireGtkDisplay } from '../../helpers/require-gtk-display';

// Xvfb runs no window manager, so GDK moves and resizes the window itself (its EWMH-less
// emulation): the X geometry before and after a real XTest press-drag-release shows the result.

/** A 120 px drag bar over plain content. */
const TITLE_BAR_PAGE = `<body style="margin:0">
  <div style="--app-region: drag; height: 120px">title</div>
  <div style="height: 120px">content</div>
</body>`;

const loadXTest = () =>
  dlopenLinux('libXtst.so.6', {
    // (display, screen /*-1: the pointer's*/, x, y, delay) -> int
    XTestFakeMotionEvent: {
      args: [FFIType.pointer, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u64],
      returns: FFIType.i32,
    },
    // (display, button, Bool is_press, delay) -> int
    XTestFakeButtonEvent: {
      args: [FFIType.pointer, FFIType.u32, FFIType.i32, FFIType.u64],
      returns: FFIType.i32,
    },
    XSync: { args: [FFIType.pointer, FFIType.i32], returns: FFIType.i32 },
  });

/** Presses the left button at `from`, drags to `to` and releases, in root coordinates. */
const dragPointer = async (
  display: Pointer,
  from: readonly [number, number],
  to: readonly [number, number],
): Promise<void> => {
  const x = loadXTest().symbols;
  const step = async (send: () => void, settleMs: number): Promise<void> => {
    send();
    x.XSync(display, 0);
    await pump(settleMs);
  };
  await step(() => x.XTestFakeMotionEvent(display, -1, from[0], from[1], 0n), 100);
  // The page reports the press through WebKit's web process before GDK takes the pointer.
  await step(() => x.XTestFakeButtonEvent(display, 1, 1, 0n), 800);
  await step(() => x.XTestFakeMotionEvent(display, -1, to[0], to[1], 0n), 300);
  await step(() => x.XTestFakeButtonEvent(display, 1, 0, 0n), 300);
};

const openFramelessPage = async (
  title: string,
): Promise<{ readonly window: NativeWindow; readonly quit: () => void }> => {
  const app = createLinuxApplication();
  app.start();
  const window = app.createWindow({ width: 320, height: 240, title, show: true, frame: false });
  let loaded = false;
  window.webContents.onNavigation((event) => {
    loaded ||= event.type === 'did-finish-load';
  });
  window.webContents.loadHTML(TITLE_BAR_PAGE, 'about:blank');
  await pumpUntil(() => loaded, 20_000);
  expect(loaded).toBe(true);
  await pump(300);
  return {
    window,
    quit: () => {
      window.close();
      app.quit();
    },
  };
};

describe.skipIf(process.platform !== 'linux')('a frameless Linux window', () => {
  test('a press on its --app-region: drag bar moves it with the pointer', async () => {
    requireGtkDisplay();
    resetCurrentAppMenuForTesting();
    const { quit } = await openFramelessPage('Frameless Drag');
    const display = openXClient();
    try {
      const xid = x11WindowOf(requireGtkWindow('Frameless Drag'));
      const before = x11Geometry(display, xid);

      await dragPointer(display, [before.x + 40, before.y + 70], [before.x + 140, before.y + 170]);

      const after = x11Geometry(display, xid);
      expect([after.x - before.x, after.y - before.y]).toEqual([100, 100]);
    } finally {
      closeXClient(display);
      quit();
    }
  });

  test('a press on its bottom-right border resizes it with the pointer', async () => {
    requireGtkDisplay();
    resetCurrentAppMenuForTesting();
    const { quit } = await openFramelessPage('Frameless Resize');
    const display = openXClient();
    try {
      const xid = x11WindowOf(requireGtkWindow('Frameless Resize'));
      const before = x11Geometry(display, xid);
      const corner = [before.x + before.width - 2, before.y + before.height - 2] as const;

      await dragPointer(display, corner, [corner[0] + 50, corner[1] + 40]);

      const after = x11Geometry(display, xid);
      expect([after.width - before.width, after.height - before.height]).toEqual([50, 40]);
    } finally {
      closeXClient(display);
      quit();
    }
  });
});
