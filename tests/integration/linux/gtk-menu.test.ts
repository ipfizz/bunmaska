import { describe, expect, test } from 'bun:test';
import { dlopen, FFIType, type Pointer } from 'bun:ffi';
import { currentPlatform } from '../../../src/common/platform';
import { cstr } from '../../../src/main/platform/cstr';
import { loadGlibFFI } from '../../../src/main/platform/linux/glib-ffi';
import { readBoolean } from '../../../src/main/platform/linux/gvariant';
import {
  getCurrentAppMenu,
  getMenuEntry,
  linuxMenuRealizer,
  resetCurrentAppMenuForTesting,
  rewireForWindow,
  setBindingsForTesting,
} from '../../../src/main/platform/linux/gtk-menu';
import { loadGMenuFFI, loadGtkMenuFFI } from '../../../src/main/platform/linux/gtk-menu-ffi';
import { loadGtkFFI } from '../../../src/main/platform/linux/gtk-ffi';
import { createLinuxApplication } from '../../../src/main/platform/linux/linux-backend';
import type { NativeWindow } from '../../../src/main/platform/native';
import { pump } from '../../helpers/gtk-pump';

/**
 * Linux-only. The REAL verification of the GTK 4 menu backend against live
 * libgio/libgtk under xvfb.
 *
 * Mirrors `cocoa-menu.test.ts` `performMenuItem`: build a menu via the real
 * realizer with an `onClick` that sets a flag, then fire the action through
 * `g_action_group_activate_action(group, "menu-N", null)` and assert the JS
 * `onClick` ran. Note the BARE action name (`menu-N`): a `GSimpleActionGroup`
 * keys actions by their own name; the `bunmaska.` prefix only applies when the
 * group is resolved through the window's inserted action namespace (the menu
 * bar). This proves click routing end-to-end (action model → signal → JSCallback
 * → JS) WITHOUT a synthetic pointer event.
 *
 * It also constructs a `GtkPopoverMenuBar` + `GtkBox` from a model (no crash),
 * verifies a window created AFTER `setApplicationMenu` builds without throwing
 * (the menu-bar window path), and verifies the default no-menu window path is
 * unchanged.
 *
 * Runs only under CI ubuntu (`xvfb-run -a`). Inert on macOS via `describe.skipIf`.
 */

const isLinux = currentPlatform() === 'linux';
const hasDisplay = isLinux && loadGtkFFI().symbols.gtk_init_check() !== 0;

describe.skipIf(!isLinux)('GTK menu backend (Linux)', () => {
  test('activate_action fires the JS onClick (real click routing)', () => {
    // Use the REAL bindings (no injection) so the JSCallback path is exercised.
    setBindingsForTesting(undefined);
    let fired = 0;
    let firedOther = 0;
    const handle = linuxMenuRealizer.realize([
      {
        label: 'Fire',
        type: 'normal',
        enabled: true,
        onClick: () => {
          fired += 1;
        },
      },
      {
        label: 'Other',
        type: 'normal',
        enabled: true,
        onClick: () => {
          firedOther += 1;
        },
      },
    ]);
    const entry = getMenuEntry(handle);
    expect(entry).toBeDefined();
    const group = entry?.group as bigint;
    const names = entry?.actionNames ?? [];
    expect(names).toHaveLength(2);

    const gio = loadGMenuFFI();
    const asPtr = (h: bigint): import('bun:ffi').Pointer =>
      Number(h) as unknown as import('bun:ffi').Pointer;
    gio.symbols.g_action_group_activate_action(asPtr(group), cstr(`${names[0]}`), null);
    expect(fired).toBe(1);
    expect(firedOther).toBe(0);
    gio.symbols.g_action_group_activate_action(asPtr(group), cstr(`${names[1]}`), null);
    expect(fired).toBe(1);
    expect(firedOther).toBe(1);

    // A popup re-realized for one window fires its role item there and frees the original.
    const copy = linuxMenuRealizer.realize([
      {
        label: 'Copy',
        type: 'normal',
        enabled: true,
        role: 'copy',
        editingCommand: 'Copy',
      },
    ]);
    const roles: string[] = [];
    const rewired = rewireForWindow(copy, (spec) => roles.push(spec.role ?? ''));
    const roleAction = rewired?.actionNames[0] ?? '';
    gio.symbols.g_action_group_activate_action(asPtr(rewired?.group ?? 0n), cstr(roleAction), null);
    expect(roles).toEqual(['copy']);
    expect(getMenuEntry(copy)).toBeUndefined();
  });

  test("a checkbox click moves the real action's check mark to the item's new state", () => {
    setBindingsForTesting(undefined);
    let checked = false;
    const handle = linuxMenuRealizer.realize([
      {
        label: 'Wrap',
        type: 'checkbox',
        enabled: true,
        checked,
        isChecked: () => checked,
        onClick: () => {
          checked = !checked;
        },
      },
    ]);
    const entry = getMenuEntry(handle);
    const name = cstr(entry?.actionNames[0] ?? '');
    const group = Number(entry?.group ?? 0n) as unknown as Pointer;
    const gio = dlopen('libgio-2.0.so.0', {
      g_action_group_get_action_state: {
        args: [FFIType.pointer, FFIType.cstring],
        returns: FFIType.pointer,
      },
    }).symbols;
    const stateNow = (): boolean | null => {
      const state = gio.g_action_group_get_action_state(group, name) as Pointer | null;
      if (state === null) {
        return null;
      }
      const glib = loadGlibFFI().symbols;
      try {
        return glib.g_variant_get_type_string(state)?.toString() === 'b'
          ? readBoolean(state)
          : null;
      } finally {
        glib.g_variant_unref(state);
      }
    };
    expect(stateNow()).toBe(false);
    loadGMenuFFI().symbols.g_action_group_activate_action(group, name, null);
    expect(checked).toBe(true);
    expect(stateNow()).toBe(true);
  });

  test.skipIf(!hasDisplay)(
    'constructs a GtkPopoverMenuBar + box from a model without crashing',
    () => {
      setBindingsForTesting(undefined);
      const handle = linuxMenuRealizer.realize([
        {
          label: 'File',
          type: 'submenu',
          enabled: true,
          submenu: [
            {
              label: 'New',
              type: 'normal',
              enabled: true,
              accelerator: 'CmdOrCtrl+N',
              onClick: () => undefined,
            },
          ],
        },
      ]);
      const entry = getMenuEntry(handle);
      const gtk = loadGtkMenuFFI();
      const asPtr = (h: bigint): import('bun:ffi').Pointer =>
        Number(h) as unknown as import('bun:ffi').Pointer;
      const menuBar = gtk.symbols.gtk_popover_menu_bar_new_from_model(
        asPtr(entry?.model as bigint),
      );
      expect(menuBar).not.toBeNull();
      const box = gtk.symbols.gtk_box_new(1 /* GTK_ORIENTATION_VERTICAL */, 0);
      expect(box).not.toBeNull();
      gtk.symbols.gtk_box_append(box, menuBar);
    },
  );

  test.skipIf(!hasDisplay)(
    'a window created AFTER setApplicationMenu builds without throwing (menu-bar path)',
    async () => {
      setBindingsForTesting(undefined);
      resetCurrentAppMenuForTesting();
      const handle = linuxMenuRealizer.realize([
        {
          label: 'App',
          type: 'submenu',
          enabled: true,
          submenu: [
            {
              label: 'Quit',
              type: 'normal',
              enabled: true,
              accelerator: 'CmdOrCtrl+Q',
              onClick: () => undefined,
            },
          ],
        },
      ]);
      linuxMenuRealizer.setApplicationMenu(handle);
      expect(getCurrentAppMenu()).toBeDefined();

      const app = createLinuxApplication();
      app.start();
      let window: NativeWindow | undefined;
      expect(() => {
        window = app.createWindow({ width: 320, height: 240, title: 'MenuBar', show: true });
      }).not.toThrow();
      await pump(100);
      window?.close();
      app.quit();
      resetCurrentAppMenuForTesting();
    },
  );

  test.skipIf(!hasDisplay)(
    'a window built with no app menu takes, swaps and drops a later one live',
    async () => {
      setBindingsForTesting(undefined);
      resetCurrentAppMenuForTesting();
      const app = createLinuxApplication();
      app.start();
      let window: NativeWindow | undefined;
      expect(() => {
        window = app.createWindow({ width: 320, height: 240, title: 'NoMenu', show: true });
      }).not.toThrow();
      await pump(100);
      const bar = (label: string) =>
        linuxMenuRealizer.realize([{ label, type: 'submenu', enabled: true, submenu: [] }]);
      expect(() => {
        linuxMenuRealizer.setApplicationMenu(bar('First'));
        linuxMenuRealizer.setApplicationMenu(bar('Second'));
        linuxMenuRealizer.setApplicationMenu(null);
        linuxMenuRealizer.setApplicationMenu(bar('Third'));
      }).not.toThrow();
      await pump(100);
      window?.close();
      linuxMenuRealizer.setApplicationMenu(null);
      app.quit();
      resetCurrentAppMenuForTesting();
    },
  );
});
