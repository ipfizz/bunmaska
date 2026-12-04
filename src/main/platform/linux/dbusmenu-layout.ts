import type { NativeMenuItemSpec } from '../services';
import { gtkLabel } from './gtk-menu';

// The com.canonical.dbusmenu item tree a tray serves: item 0 is the root, the rest are numbered
// depth-first. Hosts (KDE, GNOME's AppIndicator extension, Waybar) draw the menu from it.

export type MenuItemNode = {
  readonly id: number;
  /** Absent for the root. */
  readonly spec?: NativeMenuItemSpec;
  readonly children: readonly number[];
};

export type MenuLayout = ReadonlyMap<number, MenuItemNode>;

/** One dbusmenu property value and its D-Bus type. */
export type MenuProperty =
  | { readonly type: 's'; readonly value: string }
  | { readonly type: 'b'; readonly value: boolean }
  | { readonly type: 'i'; readonly value: number };

/** Hidden items are left out, as the GTK menus leave them out. */
export const buildMenuLayout = (items: ReadonlyArray<NativeMenuItemSpec>): MenuLayout => {
  const layout = new Map<number, MenuItemNode>();
  let nextId = 1;
  const walk = (specs: ReadonlyArray<NativeMenuItemSpec>): number[] =>
    specs
      .filter((spec) => spec.visible !== false)
      .map((spec) => {
        const id = nextId++;
        const children = spec.type === 'submenu' ? walk(spec.submenu ?? []) : [];
        layout.set(id, { id, spec, children });
        return id;
      });
  layout.set(0, { id: 0, children: walk(items) });
  return layout;
};

const SUBMENU: MenuProperty = { type: 's', value: 'submenu' };

/** The item's properties now: a check mark reads the item's live state. */
export const menuItemProperties = (node: MenuItemNode): ReadonlyMap<string, MenuProperty> => {
  const { spec } = node;
  if (spec === undefined) {
    return new Map([['children-display', SUBMENU]]);
  }
  if (spec.type === 'separator') {
    return new Map([['type', { type: 's', value: 'separator' }]]);
  }
  const properties = new Map<string, MenuProperty>([
    ['label', { type: 's', value: gtkLabel(spec.label) }],
    ['enabled', { type: 'b', value: spec.enabled }],
  ]);
  if (spec.type === 'checkbox' || spec.type === 'radio') {
    const checked = spec.isChecked?.() ?? spec.checked ?? false;
    properties.set('toggle-type', {
      type: 's',
      value: spec.type === 'checkbox' ? 'checkmark' : 'radio',
    });
    properties.set('toggle-state', { type: 'i', value: checked ? 1 : 0 });
  }
  if (spec.type === 'submenu') {
    properties.set('children-display', SUBMENU);
  }
  return properties;
};
