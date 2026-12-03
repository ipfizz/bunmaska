import { JSCallback, type Pointer } from 'bun:ffi';
import { cstr } from '../cstr';
import { loadGlibFFI } from './glib-ffi';
import { G_CONNECT_DEFAULT, loadGObjectFFI } from './gobject-ffi';
import { loadGMenuFFI } from './gtk-menu-ffi';

/** `GSimpleAction::activate(action, parameter, user_data)`. */
const ACTION_ACTIVATE_CB_DEF = { args: ['ptr', 'ptr', 'ptr'], returns: 'void' } as const;

export type Closable = { close(): void };

/** The GIO calls the menu realizer makes, injectable so its tree logic runs without GTK. */
export type Bindings = {
  gMenuNew(): bigint;
  gMenuAppend(menu: bigint, label: string, detailed: string): void;
  gMenuAppendSubmenu(menu: bigint, label: string, submenu: bigint): void;
  gMenuAppendSection(menu: bigint, section: bigint): void;
  gSimpleActionGroupNew(): bigint;
  gSimpleActionNew(name: string): bigint;
  /** A stateful boolean action (renders as a checked/unchecked menu item). */
  gSimpleActionNewStatefulBool(name: string, state: boolean): bigint;
  gSimpleActionSetEnabled(action: bigint, enabled: number): void;
  /** Moves a stateful boolean action's check mark. */
  gSimpleActionSetState(action: bigint, state: boolean): void;
  gActionMapAddAction(group: bigint, action: bigint): void;
  /** Returns the thunk, which the caller must retain. */
  connectActivate(action: bigint, thunk: () => void): Closable;
  /** `g_object_unref` a model, group or action handle. */
  unref(handle: bigint): void;
  /** Fire `detailed` on `group` without a click (tests). */
  activateAction(group: bigint, detailed: string, parameter: bigint | null): void;
};

export const realBindings = (): Bindings => {
  const gio = loadGMenuFFI();
  const gobject = loadGObjectFFI();
  const asPtr = (h: bigint): Pointer => Number(h) as unknown as Pointer;
  const asHandle = (p: Pointer | null): bigint => BigInt(p === null ? 0 : (p as unknown as number));
  // A floating ref that new_stateful and set_state sink.
  const boolean = (state: boolean) => loadGlibFFI().symbols.g_variant_new_boolean(state ? 1 : 0);
  return {
    gMenuNew: () => asHandle(gio.symbols.g_menu_new()),
    gMenuAppend: (menu, label, detailed) =>
      gio.symbols.g_menu_append(asPtr(menu), cstr(label), cstr(detailed)),
    gMenuAppendSubmenu: (menu, label, submenu) =>
      gio.symbols.g_menu_append_submenu(asPtr(menu), cstr(label), asPtr(submenu)),
    gMenuAppendSection: (menu, section) =>
      gio.symbols.g_menu_append_section(asPtr(menu), null, asPtr(section)),
    gSimpleActionGroupNew: () => asHandle(gio.symbols.g_simple_action_group_new()),
    gSimpleActionNew: (name) => asHandle(gio.symbols.g_simple_action_new(cstr(name), null)),
    gSimpleActionNewStatefulBool: (name, state) =>
      asHandle(gio.symbols.g_simple_action_new_stateful(cstr(name), null, boolean(state))),
    gSimpleActionSetEnabled: (action, enabled) =>
      gio.symbols.g_simple_action_set_enabled(asPtr(action), enabled),
    gSimpleActionSetState: (action, state) =>
      gio.symbols.g_simple_action_set_state(asPtr(action), boolean(state)),
    gActionMapAddAction: (group, action) =>
      gio.symbols.g_action_map_add_action(asPtr(group), asPtr(action)),
    connectActivate: (action, thunk) => {
      const callback = new JSCallback(
        (_action: Pointer, _parameter: Pointer, _userData: Pointer): void => {
          thunk();
        },
        ACTION_ACTIVATE_CB_DEF,
      );
      gobject.symbols.g_signal_connect_data(
        asPtr(action),
        cstr('activate'),
        callback.ptr,
        null,
        null,
        G_CONNECT_DEFAULT,
      );
      return callback;
    },
    unref: (handle) => gobject.symbols.g_object_unref(asPtr(handle)),
    activateAction: (group, detailed, parameter) =>
      gio.symbols.g_action_group_activate_action(
        asPtr(group),
        cstr(detailed),
        parameter === null ? null : asPtr(parameter),
      ),
  };
};
