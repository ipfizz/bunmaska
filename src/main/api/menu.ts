import { EventEmitter } from 'node:events';
import { BunmaskaError } from '../../common/errors';
import { service } from '../platform/index';
import type { NativeMenuItemSpec } from '../platform/services';
import type { BrowserWindow } from './browser-window';
import {
  currentWindowResolver,
  type MenuPopupOptions,
  type PopupTarget,
  resolvePopupTarget,
} from './menu-popup';
import {
  isMacroRole,
  isRole,
  MACRO_ROLE_SUBMENUS,
  type MenuMacroRole,
  type MenuRole,
  quitApp,
  ROLE_DEFAULTS,
  ROLE_NAMES,
  type UnsupportedRole,
} from './menu-roles';
import type { NativeImage } from './native-image';

export type MenuItemType = 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';

export type MenuItemOptions = {
  readonly label?: string;
  readonly type?: MenuItemType;
  /** A stable id for {@link Menu.getMenuItemById}. */
  readonly id?: string;
  readonly enabled?: boolean;
  /** `false` leaves the item out of the native menu. */
  readonly visible?: boolean;
  /** Only meaningful for `checkbox`/`radio`. */
  readonly checked?: boolean;
  /** e.g. `'CmdOrCtrl+Q'`. macOS only: Linux and Windows neither bind nor show it. */
  readonly accelerator?: string; // ponytail: Linux GtkShortcutController, Windows accelerator table
  readonly role?: MenuRole | MenuMacroRole | UnsupportedRole;
  readonly click?: MenuItemClick;
  readonly submenu?: Menu | ReadonlyArray<MenuItemOptions>;
} & IgnoredMenuItemOptions;

/** Electron's keys Bunmaska ignores, typed so Electron templates compile. */
type IgnoredMenuItemOptions = {
  readonly sublabel?: string;
  readonly toolTip?: string;
  readonly icon?: string | NativeImage;
  readonly registerAccelerator?: boolean;
  readonly acceleratorWorksWhenHidden?: boolean;
  readonly before?: readonly string[];
  readonly after?: readonly string[];
  readonly beforeGroupContaining?: readonly string[];
  readonly afterGroupContaining?: readonly string[];
};

/** Electron's signature; `event` fields are omitted when unknown. */
export type MenuItemClick = (
  menuItem: MenuItem,
  window: BrowserWindow | undefined,
  event: { readonly triggeredByAccelerator?: boolean },
) => void;

export class MenuItem {
  readonly label: string;
  readonly type: MenuItemType;
  readonly id: string | undefined;
  readonly enabled: boolean;
  readonly visible: boolean;
  checked: boolean;
  readonly accelerator: string | undefined;
  readonly role: MenuRole | undefined;
  readonly click: MenuItemClick | undefined;
  readonly submenu: Menu | undefined;

  constructor(options: MenuItemOptions) {
    this.id = options.id;
    const role =
      options.role === undefined ? undefined : ROLE_NAMES.get(options.role.toLowerCase());
    const macro = role !== undefined && isMacroRole(role) ? MACRO_ROLE_SUBMENUS[role] : undefined;
    // An unsupported role degrades to a plain item labelled with the role name.
    this.role = role !== undefined && isRole(role) ? role : undefined;
    const roleDefault = this.role !== undefined ? ROLE_DEFAULTS[this.role] : undefined;
    this.label = options.label ?? macro?.label ?? roleDefault?.label ?? options.role ?? '';
    this.enabled = options.enabled ?? true;
    this.visible = options.visible ?? true;
    this.checked = options.checked ?? false;
    this.accelerator = options.accelerator ?? roleDefault?.accelerator;
    this.click = options.click;
    const submenu = options.submenu ?? macro?.submenu;
    this.submenu =
      submenu === undefined || submenu instanceof Menu ? submenu : Menu.buildFromTemplate(submenu);
    this.type = options.type ?? (this.submenu !== undefined ? 'submenu' : 'normal');
  }
}

const { get: getRealizer, setForTesting } = service('menu');

/** @internal */
export const setMenuRealizerForTesting = setForTesting;

/** Electron groups radio items by the separators around them. */
const radioGroup = (item: MenuItem, siblings: readonly MenuItem[]): MenuItem[] => {
  let start = siblings.indexOf(item);
  while (start > 0 && siblings[start - 1]?.type !== 'separator') {
    start -= 1;
  }
  let end = start;
  while (end < siblings.length - 1 && siblings[end + 1]?.type !== 'separator') {
    end += 1;
  }
  return siblings.slice(start, end + 1).filter((other) => other.type === 'radio');
};

/** Electron's click: a checkbox flips, a radio checks itself in its group, then `click` runs. */
const activate = (item: MenuItem, siblings: readonly MenuItem[]): void => {
  if (item.type === 'checkbox') {
    item.checked = !item.checked;
  } else if (item.type === 'radio') {
    for (const other of radioGroup(item, siblings)) {
      other.checked = other === item;
    }
  }
  // ponytail: Linux/Windows menu bars show the old check mark until the next setApplicationMenu; re-realize them here
  item.click?.(item, currentWindowResolver()?.focusedWindow(), {});
};

const toSpecs = (items: readonly MenuItem[]): NativeMenuItemSpec[] =>
  items.filter((item) => item.visible).map((item) => toSpec(item, items));

const toSpec = (item: MenuItem, siblings: readonly MenuItem[]): NativeMenuItemSpec => {
  const base = {
    label: item.label,
    type: item.type,
    enabled: item.enabled,
    checked: item.checked,
    ...(item.accelerator !== undefined ? { accelerator: item.accelerator } : {}),
    ...(item.role !== undefined
      ? {
          role: item.role,
          ...(ROLE_DEFAULTS[item.role].editingCommand !== undefined
            ? { editingCommand: ROLE_DEFAULTS[item.role].editingCommand }
            : {}),
          ...(ROLE_DEFAULTS[item.role].windowAction !== undefined
            ? { windowAction: ROLE_DEFAULTS[item.role].windowAction }
            : {}),
        }
      : {}),
  };
  if (item.type === 'submenu' && item.submenu !== undefined) {
    return { ...base, submenu: toSpecs(item.submenu.items) };
  }
  // macOS routes terminate: through the app delegate; elsewhere the quit role has no native command.
  if (item.role === 'quit') {
    return { ...base, onClick: quitApp };
  }
  // A role wins over a click: one native item cannot run both (D035).
  const checkable = item.type === 'checkbox' || item.type === 'radio';
  if (
    item.role === undefined &&
    (checkable || (item.type === 'normal' && item.click !== undefined))
  ) {
    return { ...base, onClick: () => activate(item, siblings) };
  }
  return base;
};

export class Menu extends EventEmitter {
  readonly items: MenuItem[] = [];
  #popupTarget: PopupTarget | undefined;

  append(item: MenuItem): void {
    this.items.push(item);
  }

  /** `pos` is clamped to the menu's bounds. */
  insert(pos: number, item: MenuItem): void {
    this.items.splice(Math.max(0, Math.min(pos, this.items.length)), 0, item);
  }

  /** Searches submenus depth-first; `null` if not found. */
  getMenuItemById(id: string): MenuItem | null {
    for (const item of this.items) {
      if (item.id === id) {
        return item;
      }
      const nested = item.submenu?.getMenuItemById(id);
      if (nested != null) {
        return nested;
      }
    }
    return null;
  }

  static buildFromTemplate(template: ReadonlyArray<MenuItemOptions | MenuItem>): Menu {
    const menu = new Menu();
    for (const entry of template) {
      menu.append(entry instanceof MenuItem ? entry : new MenuItem(entry));
    }
    return menu;
  }

  /** `null` removes every menu bar, including installed ones; on macOS it empties the main menu. */
  static setApplicationMenu(menu: Menu | null): void {
    applicationMenuSet = true;
    applicationMenu = menu;
    getRealizer().setApplicationMenu(menu === null ? null : realizeMenu(menu));
  }

  static getApplicationMenu(): Menu | null {
    return applicationMenu;
  }

  /** Blocks on macOS and Windows (a native tracking loop, D040, D020-safe); returns at once on Linux. */
  popup(options?: MenuPopupOptions): void {
    const windowResolver = currentWindowResolver();
    if (windowResolver === undefined) {
      throw new BunmaskaError('Menu.popup is unavailable: no window backend installed');
    }
    const target = resolvePopupTarget(options, windowResolver);
    this.#popupTarget = target;
    target.popupMenu(realizeMenu(this), options?.x ?? 0, options?.y ?? 0);
  }

  /** Where `popup` blocks, only useful re-entrantly, e.g. from an item's own click. */
  closePopup(window?: BrowserWindow): void {
    const windowResolver = currentWindowResolver();
    const target =
      window !== undefined
        ? windowResolver?.resolve(window)
        : (this.#popupTarget ?? windowResolver?.focused());
    target?.closePopupMenu();
  }
}

/** The native menu for `menu`'s current items, as an opaque backend handle. @internal */
export const realizeMenu = (menu: Menu): bigint => getRealizer().realize(toSpecs(menu.items));

let applicationMenu: Menu | null = null;
let applicationMenuSet = false;

/** Electron's default menu minus unsupported roles; skipped once the app set one, even `null`. */
export const installDefaultApplicationMenu = (appName: string): void => {
  if (applicationMenuSet) {
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      {
        label: appName,
        submenu: [
          { role: 'about', label: `About ${appName}` },
          { type: 'separator' },
          { role: 'hide', label: `Hide ${appName}` },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit', label: `Quit ${appName}` },
        ],
      },
      { label: 'File', submenu: [{ role: 'close' }] },
      { role: 'editMenu' },
      { role: 'windowMenu' },
    ]),
  );
};

/** @internal */
export const resetApplicationMenuForTesting = (): void => {
  applicationMenu = null;
  applicationMenuSet = false;
};
