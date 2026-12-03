import { describe, expect, test } from 'bun:test';
import {
  type AppMenuWindow,
  createWindowsMenuRealizer,
  menuItemFlags,
} from '../../../../../src/main/platform/windows/windows-menu';
import type { NativeMenuItemSpec } from '../../../../../src/main/platform/services';

const MF_STRING = 0x0;
const MF_GRAYED = 0x1;
const MF_CHECKED = 0x8;
const MF_POPUP = 0x10;
const MF_SEPARATOR = 0x800;

describe('menuItemFlags', () => {
  test('enabled/checked compose into MF_GRAYED and MF_CHECKED', () => {
    expect(menuItemFlags(true, false)).toBe(MF_STRING);
    expect(menuItemFlags(false, false)).toBe(MF_GRAYED);
    expect(menuItemFlags(true, true)).toBe(MF_CHECKED);
    expect(menuItemFlags(false, true)).toBe(MF_GRAYED | MF_CHECKED);
  });
});

/** A user32 stand-in recording command ids appended (with their flags), menus destroyed and checks. */
const fakeUser32 = () => {
  let nextHandle = 100n;
  const commandIds: number[] = [];
  const itemFlags: number[] = [];
  const destroyed: unknown[] = [];
  const checks: unknown[][] = [];
  const api = {
    CreateMenu: () => nextHandle++,
    CreatePopupMenu: () => nextHandle++,
    AppendMenuW: (_menu: unknown, flags: unknown, id: unknown) => {
      if ((Number(flags) & (MF_POPUP | MF_SEPARATOR)) === 0) {
        commandIds.push(Number(id));
        itemFlags.push(Number(flags));
      }
      return 1;
    },
    DestroyMenu: (menu: unknown) => {
      destroyed.push(menu);
      return 1;
    },
    CheckMenuItem: (menu: unknown, id: unknown, check: unknown) => checks.push([menu, id, check]),
  };
  return { api, commandIds, itemFlags, destroyed, checks };
};

const item = (label: string, onClick?: () => void): NativeMenuItemSpec => ({
  label,
  type: 'normal',
  enabled: true,
  ...(onClick !== undefined ? { onClick } : {}),
});

const window = (actions: string[] = []): AppMenuWindow => ({
  setMenuBar: () => undefined,
  performWindowAction: (action) => actions.push(action),
});

describe('createWindowsMenuRealizer command ids', () => {
  test('stay within the 16-bit WM_COMMAND id across 70k popups and fire the newest click', () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    const fired: number[] = [];
    for (let i = 0; i < 70_000; i += 1) {
      realizer.realize([item('Item', () => fired.push(i))]);
    }
    expect(Math.max(...fake.commandIds)).toBeLessThanOrEqual(0xffff);
    realizer.dispatchMenuCommand(fake.commandIds.at(-1) ?? 0, window());
    expect(fired).toEqual([69_999]);
  });

  test('an application menu bar item keeps its click after the ids wrap around', () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    realizer.registerAppMenuWindow(window());
    const fired: string[] = [];
    realizer.setApplicationMenu(realizer.realize([item('Open', () => fired.push('open'))]));
    const barId = fake.commandIds.at(-1) ?? 0;
    for (let i = 0; i < 70_000; i += 1) {
      realizer.realize([item('Popup', () => fired.push('popup'))]);
    }
    realizer.dispatchMenuCommand(barId, window());
    expect(fired).toEqual(['open']);
  });

  test('a replaced application menu no longer holds its click handlers', () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    realizer.registerAppMenuWindow(window());
    const fired: string[] = [];
    realizer.setApplicationMenu(realizer.realize([item('Old', () => fired.push('old'))]));
    const oldBarId = fake.commandIds.at(-1) ?? 0;
    realizer.setApplicationMenu(realizer.realize([item('New', () => fired.push('new'))]));
    realizer.dispatchMenuCommand(oldBarId, window());
    expect(fired).toEqual([]);
  });
});

describe('createWindowsMenuRealizer visible', () => {
  test('a hidden item is left out of the menu', () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    realizer.realize([item('Shown'), { ...item('Debug', () => undefined), visible: false }]);
    expect(fake.commandIds).toHaveLength(1);
  });
});

describe('createWindowsMenuRealizer setApplicationMenu', () => {
  test('destroys the realized popup tree it only reads the items from', () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    const handle = realizer.realize([item('File')]);
    realizer.setApplicationMenu(handle);
    expect(fake.destroyed).toEqual([handle]);
  });
});

describe('createWindowsMenuRealizer roles', () => {
  test('a window role item acts on the window that dispatches it', () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    const actions: string[] = [];
    realizer.realize([{ ...item('Minimize'), role: 'minimize', windowAction: 'minimize' }]);
    realizer.dispatchMenuCommand(fake.commandIds.at(-1) ?? 0, window(actions));
    expect(actions).toEqual(['minimize']);
  });

  test("a role without a window action runs its onClick (Electron's JS action)", () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    let reloads = 0;
    realizer.realize([{ ...item('Reload', () => (reloads += 1)), role: 'reload' }]);
    realizer.dispatchMenuCommand(fake.commandIds.at(-1) ?? 0, window());
    expect(reloads).toBe(1);
  });
});

describe('createWindowsMenuRealizer check marks', () => {
  /** A checkbox whose click flips it in JS, as api/menu.ts does. */
  const checkbox = () => {
    const state = { checked: false };
    const item: NativeMenuItemSpec = {
      label: 'Word wrap',
      type: 'checkbox',
      enabled: true,
      checked: false,
      isChecked: () => state.checked,
      onClick: () => {
        state.checked = !state.checked;
      },
    };
    return item;
  };

  test("a menu bar's check mark follows its item after a click", () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    let bar: unknown;
    const target = { ...window(), setMenuBar: (handle: bigint | null) => (bar = handle) };
    realizer.registerAppMenuWindow(target);
    realizer.setApplicationMenu(realizer.realize([checkbox()]));
    const id = fake.commandIds.at(-1) ?? 0;
    realizer.dispatchMenuCommand(id, target);
    expect(fake.checks).toEqual([[bar, id, MF_CHECKED]]);
  });

  test("a window opened later shows the item's current mark, not the first one", () => {
    const fake = fakeUser32();
    const realizer = createWindowsMenuRealizer(() => fake.api);
    realizer.registerAppMenuWindow(window());
    realizer.setApplicationMenu(realizer.realize([checkbox()]));
    realizer.dispatchMenuCommand(fake.commandIds.at(-1) ?? 0, window());
    realizer.registerAppMenuWindow(window());
    expect((fake.itemFlags.at(-1) ?? 0) & MF_CHECKED).toBe(MF_CHECKED);
  });
});
