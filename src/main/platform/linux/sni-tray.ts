import type { Pointer } from 'bun:ffi';
import { reportingThrows } from '../../../common/report-error';
import type { TrayBackend, TrayInstance } from '../services';
import { cstr } from '../cstr';
import { emitSignal, exportObject } from './dbus-export';
import { exportDbusMenu } from './dbusmenu';
import { loadGlibFFI } from './glib-ffi';
import { takeMenuSpecs } from './gtk-menu';
import { callNoReply, closeBusConnection, openBusConnection, subscribeSignal } from './linux-dbus';
import {
  buildEmptyPixmap,
  buildIconPixmap,
  buildToolTip,
  decodeIcon,
  type Icon,
  stringTuple,
} from './sni-variants';

/**
 * Tray as a StatusNotifierItem plus its com.canonical.dbusmenu menu, each tray on its own bus
 * connection: closing it is what makes every host drop the icon. Gated by BUNMASKA_ENABLE_LINUX_TRAY
 * (unset in CI, which gets an inert tray). Create it on the pumped main thread (linux-dbus).
 */

const ITEM_PATH = '/StatusNotifierItem';
const MENU_PATH = '/MenuBar';
const SNI_IFACE = 'org.kde.StatusNotifierItem';
const WATCHER_NAME = 'org.kde.StatusNotifierWatcher';
const WATCHER_PATH = '/StatusNotifierWatcher';

/** Only served properties are declared, so GetAll never hits an unserved one. */
const SNI_XML = `<node>
 <interface name="org.kde.StatusNotifierItem">
  <property name="Category" type="s" access="read"/>
  <property name="Id" type="s" access="read"/>
  <property name="Title" type="s" access="read"/>
  <property name="Status" type="s" access="read"/>
  <property name="IconName" type="s" access="read"/>
  <property name="IconPixmap" type="a(iiay)" access="read"/>
  <property name="ToolTip" type="(sa(iiay)ss)" access="read"/>
  <property name="Menu" type="o" access="read"/>
  <property name="ItemIsMenu" type="b" access="read"/>
  <method name="Activate"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
  <method name="SecondaryActivate"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
  <method name="ContextMenu"><arg name="x" type="i" direction="in"/><arg name="y" type="i" direction="in"/></method>
  <method name="Scroll"><arg name="delta" type="i" direction="in"/><arg name="orientation" type="s" direction="in"/></method>
  <signal name="NewIcon"/>
  <signal name="NewToolTip"/>
  <signal name="NewTitle"/>
  <signal name="NewStatus"><arg name="status" type="s"/></signal>
 </interface>
</node>`;

/** Unset in CI, which gets an inert tray. */
const liveTrayEnabled = (): boolean => process.env['BUNMASKA_ENABLE_LINUX_TRAY'] === '1';

/** For a disabled gate, a missing bus or a failed export; never touches the bus. */
const inertInstance = (): TrayInstance => {
  let destroyed = false;
  return {
    setToolTip: () => undefined,
    setTitle: () => undefined,
    setImage: () => undefined,
    setContextMenu: () => undefined,
    onClick: () => undefined,
    destroy: () => {
      destroyed = true;
    },
    isDestroyed: () => destroyed,
  };
};

type State = {
  readonly id: string;
  title: string;
  toolTip: string;
  icon: Icon | null;
  click: (() => void) | null;
};

/** A floating GVariant, or null for a name GDBus would already have rejected. */
const getPropertyValue = (state: State, name: string): Pointer | null => {
  const g = loadGlibFFI().symbols;
  switch (name) {
    case 'Category':
      return g.g_variant_new_string(cstr('ApplicationStatus'));
    case 'Id':
      return g.g_variant_new_string(cstr(state.id));
    case 'Title':
      return g.g_variant_new_string(cstr(state.title));
    case 'Status':
      return g.g_variant_new_string(cstr('Active'));
    case 'IconName':
      return g.g_variant_new_string(cstr(''));
    case 'IconPixmap':
      return state.icon === null ? buildEmptyPixmap() : buildIconPixmap(state.icon);
    case 'ToolTip':
      return buildToolTip(state.title, state.toolTip);
    case 'Menu':
      return g.g_variant_new_object_path(cstr(MENU_PATH));
    case 'ItemIsMenu':
      return g.g_variant_new_boolean(0);
    default:
      return null;
  }
};

/** Fire and forget: no watcher means no icon, never a wait. */
const registerWithWatcher = (conn: Pointer): void => {
  callNoReply(
    conn,
    WATCHER_NAME,
    WATCHER_PATH,
    WATCHER_NAME,
    'RegisterStatusNotifierItem',
    stringTuple(ITEM_PATH),
  );
};

/** Null when an export failed; `conn` is then still the caller's to close. */
const createLive = (conn: Pointer, initialImage: string, appName: string): TrayInstance | null => {
  const state: State = {
    id: appName,
    title: appName,
    toolTip: '',
    icon: decodeIcon(initialImage),
    click: null,
  };
  const clicked = reportingThrows(() => state.click?.());
  // Activate is a left click; ContextMenu and the rest answer empty: hosts draw the dbusmenu.
  const item = exportObject(
    conn,
    ITEM_PATH,
    SNI_XML,
    SNI_IFACE,
    (name) => getPropertyValue(state, name),
    (method) => {
      if (method === 'Activate') {
        clicked();
      }
      return null;
    },
  );
  const menu = item === 0 ? null : exportDbusMenu(conn, MENU_PATH);
  if (menu === null) {
    return null;
  }
  let destroyed = false;
  // Subscribed first: a watcher that starts or restarts after us has no record of this item.
  subscribeSignal(
    conn,
    {
      sender: 'org.freedesktop.DBus',
      interface: 'org.freedesktop.DBus',
      member: 'NameOwnerChanged',
      path: '/org/freedesktop/DBus',
      arg0: WATCHER_NAME,
    },
    () => {
      if (!destroyed) {
        registerWithWatcher(conn);
      }
    },
  );
  registerWithWatcher(conn);
  const changed = (signal: string): void => {
    if (!destroyed) {
      emitSignal(conn, ITEM_PATH, SNI_IFACE, signal, null); // argument-less; hosts re-fetch.
    }
  };

  return {
    setToolTip: (toolTip) => {
      state.toolTip = toolTip;
      changed('NewToolTip');
    },
    setTitle: (title) => {
      state.title = title;
      changed('NewTitle');
    },
    setImage: (image) => {
      state.icon = decodeIcon(image);
      changed('NewIcon');
    },
    // One realization per call: the specs are kept and the GMenu copy released at once.
    setContextMenu: (contextMenu) => {
      if (!destroyed) {
        menu.setItems(contextMenu === null ? [] : (takeMenuSpecs(contextMenu.realize()) ?? []));
      }
    },
    onClick: (callback) => {
      state.click = callback;
    },
    destroy: () => {
      if (destroyed) {
        return;
      }
      destroyed = true;
      // Every host drops an item whose connection is gone; a Passive item stays in KDE's list.
      closeBusConnection(conn);
    },
    isDestroyed: () => destroyed,
  };
};

/** The live tray on the session bus, or on the bus at `address` (an integration test's own). */
export const createLinuxTray = (image: string, appName: string, address?: string): TrayInstance => {
  const conn = openBusConnection(address);
  if (conn === null) {
    return inertInstance();
  }
  let live: TrayInstance | null = null;
  try {
    live = createLive(conn, image, appName);
  } catch {
    // A missing gdk-pixbuf leaves the tray inert, as a missing bus does.
  }
  if (live === null) {
    closeBusConnection(conn);
  }
  return live ?? inertInstance();
};

export const linuxTrayBackend: TrayBackend = {
  create: (image, _options, appName = 'Bunmaska') =>
    liveTrayEnabled() ? createLinuxTray(image, appName) : inertInstance(),
};
