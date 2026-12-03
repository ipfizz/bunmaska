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
import type { MenuMacroRole } from './menu-role-macros';
import { type MenuRole, resolveRole, roleAction, roleSpecFields } from './menu-roles';
import type { NativeImage } from './native-image';

export type MenuItemType = 'normal' | 'separator' | 'submenu' | 'checkbox' | 'radio';

export type MenuItemOptions = {
  readonly label?: string;
  readonly type?: MenuItemType;
  /** A stable id for {@link Menu.getMenuItemById}. */
  readonly id?: string;
  readonly enabled?: boolean;
  /** `false` hides it; on macOS its accelerator still works, Electron's default. */
  readonly visible?: boolean;
  /** Only meaningful for `checkbox`/`radio`. */
  readonly checked?: boolean;
  /** e.g. `'CmdOrCtrl+Q'`. macOS only: Linux and Windows neither bind nor show it. */
  readonly accelerator?: string; // ponytail: Linux GtkShortcutController, Windows accelerator table
  readonly role?: MenuRole | MenuMacroRole;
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
  readonly role: MenuRole | MenuMacroRole | undefined;
  readonly click: MenuItemClick | undefined;
  readonly submenu: Menu | undefined;

  constructor(options: MenuItemOptions) {
    this.id = options.id;
    // An unknown role gives a plain item with an empty label, as in Electron.
    const role = options.role === undefined ? undefined : resolveRole(options.role);
    this.role = role?.role;
    this.label = options.label ?? role?.label ?? '';
    this.enabled = options.enabled ?? true;
    this.visible = options.visible ?? true;
    this.checked = options.checked ?? false;
    this.accelerator = options.accelerator ?? role?.accelerator;
    this.click = options.click;
    const submenu = options.submenu ?? role?.submenu;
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
  // ponytail: Windows menu bars show the old check mark until the next setApplicationMenu; sync them from isChecked
  item.click?.(item, currentWindowResolver()?.focusedWindow(), {});
};

const toSpecs = (items: readonly MenuItem[]): NativeMenuItemSpec[] =>
  items.map((item) => toSpec(item, items));

const toSpec = (item: MenuItem, siblings: readonly MenuItem[]): NativeMenuItemSpec => {
  const base = {
    label: item.label,
    type: item.type,
    enabled: item.enabled,
    checked: item.checked,
    ...(item.type === 'checkbox' || item.type === 'radio' ? { isChecked: () => item.checked } : {}),
    ...(item.visible ? {} : { visible: false }),
    ...(item.accelerator !== undefined ? { accelerator: item.accelerator } : {}),
    ...(item.role !== undefined ? roleSpecFields(item.role) : {}),
  };
  if (item.type === 'submenu' && item.submenu !== undefined) {
    return { ...base, submenu: toSpecs(item.submenu.items) };
  }
  // A realizer's native action for the role wins over onClick (D035). Like Electron, a role's
  // JS action wins over the click, which still runs when the role has nothing to act on.
  const action = item.role === undefined ? undefined : roleAction(item.role);
  if (action !== undefined) {
    return {
      ...base,
      onClick: () => {
        if (!action()) {
          activate(item, siblings);
        }
      },
    };
  }
  const checkable = item.type === 'checkbox' || item.type === 'radio';
  if (checkable || (item.type === 'normal' && item.click !== undefined)) {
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

/** Electron's macOS default menu without its Help links; skipped once the app set one, even `null`. */
export const installDefaultApplicationMenu = (): void => {
  if (applicationMenuSet) {
    return;
  }
  Menu.setApplicationMenu(
    Menu.buildFromTemplate([
      { role: 'appMenu' },
      { role: 'fileMenu' },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      { role: 'windowMenu' },
    ]),
  );
};

/** @internal */
export const resetApplicationMenuForTesting = (): void => {
  applicationMenu = null;
  applicationMenuSet = false;
};
