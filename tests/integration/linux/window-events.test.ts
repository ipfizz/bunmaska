import { describe, expect, test } from 'bun:test';
import { requireGtkDisplay } from '../../helpers/require-gtk-display';
import { createLinuxApplication } from '../../../src/main/platform/linux/linux-backend';
import type { NativeWindow, WindowEventType } from '../../../src/main/platform/native';
import { pump, pumpUntil } from '../../helpers/gtk-pump';
import {
  fakeWindowManager,
  gtkProbe,
  gtkWindowTitled,
  requireGtkWindow,
} from '../../helpers/gtk-window';
import { settled } from '../../helpers/settled';

// Real GTK 4 under Xvfb, which has no window manager to grant focus or honour maximize.

const isLinux = process.platform === 'linux';

describe.skipIf(!isLinux)('Linux window lifecycle events end-to-end', () => {
  test('resize event fires and preventable close vetoes then closes', async () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window: NativeWindow = app.createWindow({
      width: 320,
      height: 240,
      title: 'Linux Events',
      show: true,
    });

    const counts = new Map<WindowEventType, number>();
    const bump = (type: WindowEventType): void => {
      window.onWindowEvent(type, () => {
        counts.set(type, (counts.get(type) ?? 0) + 1);
      });
    };
    bump('resize');
    bump('show');

    await pump(200);

    // Resize: changing the default size flips notify::default-width/height.
    window.setSize(500, 400);
    await pumpUntil(() => (counts.get('resize') ?? 0) > 0, 3000);
    expect(counts.get('resize') ?? 0).toBeGreaterThan(0);

    // Preventable close: veto keeps the window open.
    let prevent = true;
    window.onClose(() => prevent);
    let closed = 0;
    window.onClosed(() => {
      closed += 1;
    });

    window.close();
    expect(closed).toBe(0);

    // Closing never leaves an in-flight script hanging: it settles either way (a hang times out).
    const pending = window.webContents.executeJavaScript('1 + 1');
    prevent = false;
    window.close();

    expect(closed).toBe(1);
    await pending.catch(() => undefined);

    app.quit();
  });

  test("the title bar's close asks the close listener: a veto keeps the window, else it closes once", async () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({ width: 200, height: 120, title: 'Title Bar', show: true });
    let closed = 0;
    window.onClosed(() => {
      closed += 1;
    });
    let veto = true;
    window.onClose(() => veto);
    await pump(100);
    const native = requireGtkWindow('Title Bar');

    // gtk_window_close emits close-request, as the title bar's button does.
    gtkProbe().gtk_window_close(native);
    expect(closed).toBe(0);
    expect(gtkProbe().gtk_widget_get_visible(requireGtkWindow('Title Bar'))).toBe(1);

    veto = false;
    gtkProbe().gtk_window_close(native);
    await pump(50);

    expect(closed).toBe(1);
    expect(gtkWindowTitled('Title Bar')).toBeNull();
    const late = await window.webContents.executeJavaScript('1').then(
      () => 'resolved',
      (error: Error) => error.message,
    );
    expect(late).toContain('destroyed');
    app.quit();
  });

  test('a throwing close listener still closes and tears the window down', async () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({
      width: 200,
      height: 120,
      title: 'Throwing Close',
      show: true,
    });
    let closed = 0;
    window.onClosed(() => {
      closed += 1;
    });
    window.onClose(() => {
      throw new Error('listener bug');
    });

    window.close();

    expect(closed).toBe(1);
    expect(await settled(window.webContents.executeJavaScript('1'))).toThrow('destroyed');
    app.quit();
  });

  test('focus() leaves a hidden window hidden, as Electron does', async () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({
      width: 200,
      height: 120,
      title: 'Focus Hidden',
      show: false,
    });
    let shown = 0;
    window.onWindowEvent('show', () => {
      shown += 1;
    });

    window.focus();
    await pump(50);

    expect(gtkProbe().gtk_widget_get_visible(requireGtkWindow('Focus Hidden'))).toBe(0);
    expect(window.isVisible()).toBe(false);
    expect(shown).toBe(0);
    window.close();
    app.quit();
  });

  test('minimize() and restore() each emit their event once and set isMinimized()', async () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({ width: 200, height: 120, title: 'Minimize', show: true });
    const seen: string[] = [];
    window.onWindowEvent('minimize', () => seen.push('minimize'));
    window.onWindowEvent('restore', () => seen.push('restore'));
    await pump(100);

    window.minimize();
    window.minimize();
    expect(window.isMinimized()).toBe(true);
    window.restore();
    window.restore();

    expect(window.isMinimized()).toBe(false);
    expect(seen).toEqual(['minimize', 'restore']);
    window.close();
    app.quit();
  });

  test("the window manager's minimize and restore reach the window's events", async () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({ width: 200, height: 120, title: 'WM Minimize', show: true });
    const seen: string[] = [];
    window.onWindowEvent('minimize', () => seen.push('minimize'));
    window.onWindowEvent('restore', () => seen.push('restore'));
    await pump(200);
    const wm = fakeWindowManager(requireGtkWindow('WM Minimize'));
    try {
      wm.setHidden(true);
      await pumpUntil(() => seen.length === 1, 3000);
      expect(seen).toEqual(['minimize']);
      expect(window.isMinimized()).toBe(true);

      wm.setHidden(false);
      await pumpUntil(() => seen.length === 2, 3000);
      expect(seen).toEqual(['minimize', 'restore']);
      expect(window.isMinimized()).toBe(false);
    } finally {
      wm.close();
      window.close();
      app.quit();
    }
  });

  test('getBounds of a hidden window reports the size last set', () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({ width: 800, height: 600, title: 'Hidden', show: false });

    window.setSize(1024, 768);

    expect(window.getBounds()).toEqual({ x: 0, y: 0, width: 1024, height: 768 });
    window.close();
    app.quit();
  });

  test('calls after close never touch the freed window or view', () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({ width: 200, height: 120, title: 'After Close', show: true });
    window.webContents.loadHTML('<p>x</p>');
    window.close();

    window.setTitle('ignored');
    window.show();
    window.webContents.loadURL('about:blank');
    window.webContents.sendEnvelopeToRenderer('{"kind":"send","channel":"late","args":[]}');

    expect(window.isVisible()).toBe(false);
    expect(window.isFocused()).toBe(false);
    expect(window.getBounds()).toEqual({ x: 0, y: 0, width: 200, height: 120 });
    expect(window.webContents.getURL()).toBe('');
    expect(window.webContents.canGoBack()).toBe(false);
    app.quit();
  });

  test('a close listener that destroys the window does not destroy it twice', () => {
    requireGtkDisplay();
    const app = createLinuxApplication();
    app.start();
    const window = app.createWindow({
      width: 200,
      height: 120,
      title: 'Destroy In Close',
      show: true,
    });
    let closed = 0;
    window.onClosed(() => {
      closed += 1;
    });
    window.onClose(() => {
      window.destroy();
      return false;
    });

    window.close();

    expect(closed).toBe(1);
    app.quit();
  });
});
