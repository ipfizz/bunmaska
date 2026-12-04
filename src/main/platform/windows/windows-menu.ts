import { FFIError } from '../../../common/errors';
import type { MenuRealizer, MenuWindowAction, NativeMenuItemSpec } from '../services';
import { wstr } from './win32';
import { loadUser32 } from './win32-ffi';

// The application menu is a bar per window (an HMENU belongs to one window); bar clicks
// arrive as WM_COMMAND on the window's JSCallback frame proc (D043).

// AppendMenuW flags.
const MF_STRING = 0x0;
const MF_SEPARATOR = 0x800;
const MF_POPUP = 0x10;
const MF_CHECKED = 0x8;
const MF_UNCHECKED = 0x0; // with MF_BYCOMMAND (0): CheckMenuItem finds the id in any submenu
const MF_GRAYED = 0x1;

/** `WM_COMMAND` carries the id in LOWORD(wParam), so ids live in 1..0xFFFF. */
const MAX_COMMAND_ID = 0xffff;

/** The AppendMenuW flags for a normal/checkbox/radio item. Pure. */
export const menuItemFlags = (enabled: boolean, checked: boolean): number => {
  let flags = MF_STRING;
  if (!enabled) {
    flags |= MF_GRAYED;
  }
  if (checked) {
    flags |= MF_CHECKED;
  }
  return flags;
};

/** The user32 calls the realizer makes. */
type MenuApi = Pick<
  ReturnType<typeof loadUser32>['symbols'],
  'CreateMenu' | 'CreatePopupMenu' | 'AppendMenuW' | 'DestroyMenu' | 'CheckMenuItem'
>;

/** A window that can carry the application menu bar (its native `setMenuBar`). */
export type AppMenuWindow = {
  /** Attach an HMENU bar, or remove it with `null`. The window owns the HMENU. */
  setMenuBar(menuBar: bigint | null): void;
  /** Run a window role (minimize, close, zoom, togglefullscreen) on this window. */
  performWindowAction(action: MenuWindowAction): void;
};

/** The Windows realizer plus the command dispatch the window calls after a popup. */
export type WindowsMenuRealizer = MenuRealizer & {
  /** Run the item stored for `commandId` (a `TrackPopupMenu`/`WM_COMMAND` result) on `window`. */
  dispatchMenuCommand(commandId: number, window: AppMenuWindow): void;
  /** Start mirroring the application menu onto `window` (and apply it if one is set). */
  registerAppMenuWindow(window: AppMenuWindow): void;
  /** Stop mirroring the application menu onto `window` (on window close). */
  unregisterAppMenuWindow(window: AppMenuWindow): void;
};

type Command = (window: AppMenuWindow) => void;

/** The live check mark: Electron flips `checked` in JS on a click, so `checked` is only the first. */
const isChecked = (item: NativeMenuItemSpec): boolean =>
  item.isChecked?.() ?? item.checked ?? false;

/** A checkable item on an installed bar, by its command id. */
type CheckMark = { readonly id: number; readonly item: NativeMenuItemSpec };

/** One window's installed bar: its HMENU (0 for none), command ids and checkable items. */
type Bar = { readonly handle: bigint; readonly ids: number[]; readonly marks: CheckMark[] };

/** A window role acts natively (D035); other items run their onClick, a role's JS action or the click. */
const commandFor = ({ onClick, windowAction }: NativeMenuItemSpec): Command | undefined =>
  // ponytail: editing roles get no native command; WinCairo's C API has no editing-command call
  windowAction !== undefined ? (window) => window.performWindowAction(windowAction) : onClick;

export const createWindowsMenuRealizer = (
  user32: () => MenuApi = () => loadUser32().symbols,
): WindowsMenuRealizer => {
  // Every id on a menu that may still be shown, with what it runs (undefined for an inert role).
  const commands = new Map<number, Command | undefined>();
  let lastCommandId = 0;
  const bars = new Map<AppMenuWindow, Bar>();
  let appMenuItems: ReadonlyArray<NativeMenuItemSpec> | null = null;
  // menu.ts consumes each realize() result before the next one (a popup is destroyed
  // once TrackPopupMenu returns; setApplicationMenu reads it at once), so one slot
  // recovers the spec from the handle and frees the previous result's ids.
  let lastRealized:
    | { handle: bigint; items: ReadonlyArray<NativeMenuItemSpec>; ids: number[] }
    | undefined;

  const allocateId = (command: Command | undefined): number => {
    for (let tries = 0; tries < MAX_COMMAND_ID; tries += 1) {
      lastCommandId = (lastCommandId % MAX_COMMAND_ID) + 1;
      if (!commands.has(lastCommandId)) {
        commands.set(lastCommandId, command);
        return lastCommandId;
      }
    }
    throw new FFIError('menu: all 65535 command ids are in use');
  };

  const release = (ids: ReadonlyArray<number>): void => {
    for (const id of ids) {
      commands.delete(id);
    }
  };

  /** Build a menu bar (`CreateMenu`, no separators) or a popup; `ids` and `marks` collect its items. */
  const build = (
    items: ReadonlyArray<NativeMenuItemSpec>,
    bar: boolean,
    ids: number[],
    marks: CheckMark[] = [],
  ): bigint => {
    const api = user32();
    const hmenu = bar ? api.CreateMenu() : api.CreatePopupMenu();
    for (const item of items) {
      if (item.visible === false) {
        continue;
      }
      if (item.type === 'separator') {
        if (!bar) {
          api.AppendMenuW(hmenu, MF_SEPARATOR, 0n, null);
        }
        continue;
      }
      const labelBuffer = wstr(item.label); // AppendMenuW copies the label
      if (item.type === 'submenu' && item.submenu !== undefined) {
        const flags = MF_POPUP | MF_STRING | (item.enabled ? 0 : MF_GRAYED);
        api.AppendMenuW(hmenu, flags, build(item.submenu, false, ids, marks), labelBuffer);
        continue;
      }
      const id = allocateId(commandFor(item));
      ids.push(id);
      if (item.isChecked !== undefined) {
        marks.push({ id, item });
      }
      api.AppendMenuW(hmenu, menuItemFlags(item.enabled, isChecked(item)), BigInt(id), labelBuffer);
    }
    return hmenu;
  };

  const installBar = (window: AppMenuWindow): void => {
    release(bars.get(window)?.ids ?? []);
    const ids: number[] = [];
    const marks: CheckMark[] = [];
    const handle = appMenuItems === null ? 0n : build(appMenuItems, true, ids, marks);
    bars.set(window, { handle, ids, marks });
    window.setMenuBar(appMenuItems === null ? null : handle);
  };

  /** A click flips checkboxes and radio groups in JS; every installed bar's marks follow them. */
  const syncCheckMarks = (): void => {
    const api = user32();
    for (const { handle, marks } of bars.values()) {
      for (const { id, item } of marks) {
        api.CheckMenuItem(handle, id, isChecked(item) ? MF_CHECKED : MF_UNCHECKED);
      }
    }
  };

  return {
    realize(items: ReadonlyArray<NativeMenuItemSpec>): bigint {
      release(lastRealized?.ids ?? []);
      const ids: number[] = [];
      const handle = build(items, false, ids);
      lastRealized = { handle, items, ids };
      return handle;
    },

    setApplicationMenu(menu: bigint | null): void {
      if (menu === null) {
        appMenuItems = null;
      } else if (lastRealized?.handle === menu) {
        appMenuItems = lastRealized.items;
        release(lastRealized.ids);
        user32().DestroyMenu(menu);
        lastRealized = undefined;
      }
      for (const window of bars.keys()) {
        installBar(window);
      }
    },

    registerAppMenuWindow(window: AppMenuWindow): void {
      bars.set(window, { handle: 0n, ids: [], marks: [] });
      if (appMenuItems !== null) {
        installBar(window);
      }
    },

    unregisterAppMenuWindow(window: AppMenuWindow): void {
      release(bars.get(window)?.ids ?? []);
      bars.delete(window);
    },

    dispatchMenuCommand(commandId: number, window: AppMenuWindow): void {
      try {
        commands.get(commandId)?.(window);
      } finally {
        syncCheckMarks();
      }
    },
  };
};

/** The process-wide Windows menu realizer (the window dispatches commands into it). */
export const windowsMenuRealizer = createWindowsMenuRealizer();
