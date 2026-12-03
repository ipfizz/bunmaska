import type { Pointer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { cstr } from '../cstr';
import type { NativeMenuItemSpec } from '../services';
import { GTK_FALSE, GTK_TRUE, loadGtkFFI } from './gtk-ffi';
import {
  ACTION_GROUP_PREFIX,
  type CurrentAppMenu,
  getCurrentAppMenu,
  onAppMenuChanged,
  realizeForWindow,
  rewireForWindow,
} from './gtk-menu';
import { loadGtkMenuFFI } from './gtk-menu-ffi';
import { loadWebKitGtkFFI } from './webkitgtk-ffi';

/** `GtkOrientation`: stack the menu bar above the webview vertically. */
const GTK_ORIENTATION_VERTICAL = 1;

/** The window a menu acts on (D039). */
export type MenuHost = {
  readonly window: Pointer;
  readonly view: Pointer;
  /** GTK symbols while the window lives; `undefined` once it is destroyed (freed). */
  readonly gtk: () => ReturnType<typeof loadGtkFFI>['symbols'] | undefined;
  readonly close: () => void;
  readonly minimize: () => void;
};

/** One window's copy of the application menu bar, its role items and its context-menu popover. */
export class LinuxWindowMenus {
  readonly #host: MenuHost;
  readonly #box: Pointer;
  #menuBar: Pointer | null = null;
  #menuBarVisible = true;
  #activePopover: Pointer | null = null;
  readonly #releaseAppMenu: () => void;

  constructor(host: MenuHost) {
    this.#host = host;
    // Always a box, so a later setApplicationMenu can prepend a bar without reparenting the view.
    const menu = loadGtkMenuFFI().symbols;
    const box = menu.gtk_box_new(GTK_ORIENTATION_VERTICAL, 0);
    if (box === null) {
      throw new FFIError('gtk_box_new() returned NULL');
    }
    this.#box = box;
    // A vertical box gives a non-expanding child its natural height, which is 0 for a webview.
    menu.gtk_widget_set_vexpand(host.view, 1);
    menu.gtk_box_append(box, host.view);
    loadGtkFFI().symbols.gtk_window_set_child(host.window, box);
    this.#setAppMenu(getCurrentAppMenu());
    this.#releaseAppMenu = onAppMenuChanged((appMenu) => this.#setAppMenu(appMenu));
  }

  /** Stops following the application menu; the window closed. */
  release(): void {
    this.#releaseAppMenu();
  }

  /** Swap this window's bar for `appMenu`'s, realized per window so role items act here (D039). */
  #setAppMenu(appMenu: CurrentAppMenu | undefined): void {
    if (this.#host.gtk() === undefined) {
      return;
    }
    const menu = loadGtkMenuFFI().symbols;
    if (this.#menuBar !== null) {
      menu.gtk_box_remove(this.#box, this.#menuBar);
      this.#menuBar = null;
    }
    if (appMenu === undefined) {
      return;
    }
    // ponytail: a replaced bar's realization stays retained; release it once the bar is finalized.
    const entry = realizeForWindow(appMenu.specs, (spec) => this.#dispatchRole(spec));
    const bar = menu.gtk_popover_menu_bar_new_from_model(Number(entry.model) as unknown as Pointer);
    if (bar === null) {
      return;
    }
    menu.gtk_box_prepend(this.#box, bar);
    this.#menuBar = bar;
    if (!this.#menuBarVisible) {
      loadGtkFFI().symbols.gtk_widget_set_visible(bar, GTK_FALSE);
    }
    menu.gtk_widget_insert_action_group(
      this.#host.window,
      cstr(ACTION_GROUP_PREFIX),
      Number(entry.group) as unknown as Pointer,
    );
  }

  setMenuBarVisible(visible: boolean): void {
    this.#menuBarVisible = visible;
    if (this.#menuBar !== null) {
      this.#host.gtk()?.gtk_widget_set_visible(this.#menuBar, visible ? GTK_TRUE : GTK_FALSE);
    }
  }

  /** Run a menu role on this window and its view (D039). */
  #dispatchRole(spec: NativeMenuItemSpec): void {
    const gtk = this.#host.gtk(); // undefined once closed: the view and window may be freed.
    if (gtk === undefined) {
      return;
    }
    const win = this.#host.window;
    if (spec.editingCommand !== undefined) {
      loadWebKitGtkFFI().symbols.webkit_web_view_execute_editing_command(
        this.#host.view,
        cstr(spec.editingCommand),
      );
    } else if (spec.windowAction === 'minimize') {
      this.#host.minimize();
    } else if (spec.windowAction === 'close') {
      this.#host.close();
    } else if (spec.windowAction === 'zoom') {
      if (gtk.gtk_window_is_maximized(win) !== 0) {
        gtk.gtk_window_unmaximize(win);
      } else {
        gtk.gtk_window_maximize(win);
      }
    } else if (spec.windowAction === 'togglefullscreen') {
      if (gtk.gtk_window_is_fullscreen(win) !== 0) {
        gtk.gtk_window_unfullscreen(win);
      } else {
        gtk.gtk_window_fullscreen(win);
      }
    } // ponytail: appAction roles (quit/about) are inert on a Linux click; their shortcuts work (D039)
  }

  popupMenu(menuHandle: bigint, x: number, y: number): void {
    if (this.#host.gtk() === undefined) {
      return;
    }
    // ponytail: each popup's wired realization stays retained; release it once its popover is finalized.
    const entry = rewireForWindow(menuHandle, (spec) => this.#dispatchRole(spec));
    if (entry === undefined) {
      return; // unknown handle
    }
    const menu = loadGtkMenuFFI();
    this.closePopupMenu(); // replace any open popover.
    const popover = menu.symbols.gtk_popover_menu_new_from_model(
      Number(entry.model) as unknown as Pointer,
    );
    if (popover === null) {
      return;
    }
    menu.symbols.gtk_widget_set_parent(popover, this.#host.window);
    // Without its action group the items render but stay inert.
    menu.symbols.gtk_widget_insert_action_group(
      popover,
      cstr(ACTION_GROUP_PREFIX),
      Number(entry.group) as unknown as Pointer,
    );
    // A 1x1 GdkRectangle { x, y, width, height } is a point, window-relative.
    menu.symbols.gtk_popover_set_pointing_to(popover, new Int32Array([x, y, 1, 1]));
    menu.symbols.gtk_popover_popup(popover); // non-blocking; item activation fires via the pump.
    this.#activePopover = popover;
  }

  /** Also after the window closed: teardown drops an open popover. */
  closePopupMenu(): void {
    if (this.#activePopover === null) {
      return;
    }
    const menu = loadGtkMenuFFI();
    menu.symbols.gtk_popover_popdown(this.#activePopover);
    menu.symbols.gtk_widget_unparent(this.#activePopover);
    this.#activePopover = null;
  }
}
