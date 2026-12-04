import { reportingThrows } from '../../../common/report-error';
import type { MenuRealizer, NativeMenuItemSpec } from '../services';
import { type Bindings, type Closable, realBindings } from './gtk-menu-bindings';
import { deferCallbackClose } from './gtk-signals';

export type { Bindings } from './gtk-menu-bindings';

/**
 * GMenu models plus one GSimpleActionGroup per realization, inserted as `bunmaska` (D039).
 * Only a realization no widget ever showed is released: a shown one keeps its activate thunks,
 * or GObject jumps into a freed trampoline on the next click (a past SIGSEGV). No accelerators (D035).
 */

/** The prefix every realization's action group is inserted under. */
export const ACTION_GROUP_PREFIX = 'bunmaska';

let actionCounter = 0;

/** Process-unique, e.g. `menu-0`. */
export const actionName = (): string => `menu-${actionCounter++}`;

/** The `detailed_action` a GMenu item references, e.g. `bunmaska.menu-0`. */
export const detailedAction = (name: string): string => `${ACTION_GROUP_PREFIX}.${name}`;

/** A check-mark action (borrowed from its realization's group) and the item it shows. */
type Checkable = { readonly action: bigint; readonly spec: NativeMenuItemSpec };

export type MenuEntry = {
  /** Also the realizer's handle. */
  readonly model: bigint;
  /** Shared by the whole tree, submenus included. */
  readonly group: bigint;
  /** In realization order. */
  readonly actionNames: string[];
  /** Activate thunks; must outlive the menu. */
  readonly retained: Closable[];
  readonly checkables: Checkable[];
  /** Kept so a window can re-realize the tree with role wiring. */
  readonly specs: ReadonlyArray<NativeMenuItemSpec>;
};

const menuEntries = new Map<bigint, MenuEntry>();

/** Only the specs: every window realizes its own bar from them (D039). */
export type CurrentAppMenu = {
  readonly specs: ReadonlyArray<NativeMenuItemSpec>;
};

let currentAppMenu: CurrentAppMenu | undefined;

/** Live windows register here to swap their bar on every `setApplicationMenu`. */
const appMenuListeners = new Set<(menu: CurrentAppMenu | undefined) => void>();
export const onAppMenuChanged = (
  listener: (menu: CurrentAppMenu | undefined) => void,
): (() => void) => {
  appMenuListeners.add(listener);
  return () => {
    appMenuListeners.delete(listener);
  };
};

let injectedBindings: Bindings | undefined;

const bindings = (): Bindings => injectedBindings ?? realBindings();

/** Override the native bindings. Test-only. */
export const setBindingsForTesting = (fake: Bindings | undefined): void => {
  injectedBindings = fake;
};

const isChecked = (spec: NativeMenuItemSpec): boolean =>
  spec.isChecked?.() ?? spec.checked ?? false;

/** Electron flips `checked` in JS on a click; every live check mark follows, radio groups too. */
const syncCheckMarks = (b: Bindings): void => {
  for (const entry of menuEntries.values()) {
    for (const { action, spec } of entry.checkables) {
      b.gSimpleActionSetState(action, isChecked(spec));
    }
  }
};

type WalkContext = {
  readonly b: Bindings;
  readonly group: bigint;
  readonly actionNames: string[];
  readonly retained: Closable[];
  readonly checkables: Checkable[];
  /** Per-window role handler; when set, a role item is wired live to it instead of being inert. */
  readonly dispatchRole?: ((spec: NativeMenuItemSpec) => void) | undefined;
};

/** Electron `&` mnemonics as GTK (and dbusmenu) underlines (`&&` is a literal `&`); `_` doubled. */
export const gtkLabel = (label: string): string =>
  label.replace(/_/g, '__').replace(/&(&?)/g, (_match, escaped: string) => (escaped ? '&' : '_'));

const wireAction = (
  ctx: WalkContext,
  model: bigint,
  label: string,
  name: string,
  action: bigint,
  thunk: () => void,
): void => {
  ctx.retained.push(ctx.b.connectActivate(action, reportingThrows(thunk)));
  ctx.b.gActionMapAddAction(ctx.group, action);
  ctx.b.unref(action); // the group holds it now
  ctx.actionNames.push(name);
  ctx.b.gMenuAppend(model, gtkLabel(label), detailedAction(name));
};

const appendItems = (
  ctx: WalkContext,
  root: bigint,
  items: ReadonlyArray<NativeMenuItemSpec>,
): void => {
  let model = root;
  for (const spec of items) {
    if (spec.visible === false) {
      continue;
    }
    if (spec.type === 'separator') {
      // GTK draws a divider only above a NON-empty section, so later items go inside it.
      model = ctx.b.gMenuNew();
      ctx.b.gMenuAppendSection(root, model);
      ctx.b.unref(model); // `root` holds the section; later items still go in through `model`.
      continue;
    }
    if (spec.type === 'submenu' && spec.submenu !== undefined) {
      const child = ctx.b.gMenuNew();
      appendItems(ctx, child, spec.submenu);
      ctx.b.gMenuAppendSubmenu(model, gtkLabel(spec.label), child);
      ctx.b.unref(child);
      continue;
    }
    // Role items act on THIS window via dispatchRole (D039). Roles with no Linux action, or
    // realized without a dispatcher, fall through to their onClick, else an inert label.
    if (
      spec.role !== undefined &&
      ctx.dispatchRole !== undefined &&
      (spec.editingCommand !== undefined || spec.windowAction !== undefined)
    ) {
      const name = actionName();
      const action = ctx.b.gSimpleActionNew(name);
      ctx.b.gSimpleActionSetEnabled(action, spec.enabled === false ? 0 : 1);
      const dispatch = ctx.dispatchRole;
      wireAction(ctx, model, spec.label, name, action, () => dispatch(spec));
      continue;
    }
    const onClick = spec.onClick;
    if ((spec.type === 'checkbox' || spec.type === 'radio') && onClick !== undefined) {
      const name = actionName();
      const action = ctx.b.gSimpleActionNewStatefulBool(name, isChecked(spec));
      ctx.b.gSimpleActionSetEnabled(action, spec.enabled ? 1 : 0);
      ctx.checkables.push({ action, spec });
      wireAction(ctx, model, spec.label, name, action, () => {
        try {
          onClick();
        } finally {
          syncCheckMarks(ctx.b);
        }
      });
      continue;
    }
    if (spec.type === 'normal' && onClick !== undefined) {
      const name = actionName();
      const action = ctx.b.gSimpleActionNew(name);
      ctx.b.gSimpleActionSetEnabled(action, spec.enabled ? 1 : 0);
      wireAction(ctx, model, spec.label, name, action, onClick);
      continue;
    }
    // No onClick: an inert label.
    ctx.b.gMenuAppend(model, gtkLabel(spec.label), detailedAction(actionName()));
  }
};

/** Realize `items` (role-wired when `dispatchRole` is given) and store the entry. */
const realizeCore = (
  items: ReadonlyArray<NativeMenuItemSpec>,
  dispatchRole?: (spec: NativeMenuItemSpec) => void,
): MenuEntry => {
  const b = bindings();
  const model = b.gMenuNew();
  const group = b.gSimpleActionGroupNew();
  const ctx: WalkContext = {
    b,
    group,
    actionNames: [],
    retained: [],
    checkables: [],
    dispatchRole,
  };
  appendItems(ctx, model, items);
  const entry: MenuEntry = {
    model,
    group,
    actionNames: ctx.actionNames,
    retained: ctx.retained,
    checkables: ctx.checkables,
    specs: items,
  };
  menuEntries.set(model, entry);
  return entry;
};

/** Realize without role wiring; returns the model handle. */
const realize = (items: ReadonlyArray<NativeMenuItemSpec>): bigint => realizeCore(items).model;

/** A per-window realization whose role items dispatch to that window (D039). */
export const realizeForWindow = (
  items: ReadonlyArray<NativeMenuItemSpec>,
  dispatchRole: (spec: NativeMenuItemSpec) => void,
): MenuEntry => realizeCore(items, dispatchRole);

/**
 * Release `handle`'s realization, keeping its specs. Only for a handle no widget ever showed:
 * its actions are unreachable, so closing its thunks cannot race a click.
 */
const releaseUnshown = (handle: bigint): MenuEntry | undefined => {
  const entry = menuEntries.get(handle);
  if (entry === undefined) {
    return undefined;
  }
  menuEntries.delete(handle);
  const b = bindings();
  b.unref(entry.model);
  b.unref(entry.group);
  deferCallbackClose(entry.retained);
  return entry;
};

/** The specs of a never-shown `handle`, its realization released: for a host that draws them. */
export const takeMenuSpecs = (handle: bigint): ReadonlyArray<NativeMenuItemSpec> | undefined =>
  releaseUnshown(handle)?.specs;

/** Re-realize a never-shown `handle` with its role items dispatching to one window. */
export const rewireForWindow = (
  handle: bigint,
  dispatchRole: (spec: NativeMenuItemSpec) => void,
): MenuEntry | undefined => {
  const original = releaseUnshown(handle);
  return original === undefined ? undefined : realizeCore(original.specs, dispatchRole);
};

/** Also swaps (or, for `null`, removes) the bars of live windows, as Electron does on Linux. */
const setApplicationMenu = (menuHandle: bigint | null): void => {
  if (menuHandle === null) {
    currentAppMenu = undefined;
  } else {
    const entry = releaseUnshown(menuHandle);
    if (entry === undefined) {
      throw new Error(`setApplicationMenu: unknown menu handle ${menuHandle}`);
    }
    currentAppMenu = { specs: entry.specs };
  }
  for (const listener of [...appMenuListeners]) {
    listener(currentAppMenu);
  }
};

/** `undefined` for an unknown handle. */
export const getMenuEntry = (handle: bigint): MenuEntry | undefined => menuEntries.get(handle);

/** Read when a LinuxWindow is constructed, to attach its menu bar. */
export const getCurrentAppMenu = (): CurrentAppMenu | undefined => currentAppMenu;

/** Test-only. */
export const resetCurrentAppMenuForTesting = (): void => {
  currentAppMenu = undefined;
};

export const linuxMenuRealizer: MenuRealizer = {
  realize,
  setApplicationMenu,
};
