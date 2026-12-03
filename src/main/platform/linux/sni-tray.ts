import { CString, JSCallback, type Pointer, ptr } from 'bun:ffi';
import { reportCallbackError } from '../../../common/report-error';
import type { TrayBackend, TrayInstance } from '../services';
import { cstr } from '../cstr';
import {
  DBUS_GET_PROPERTY_CB_DEF,
  DBUS_METHOD_CALL_CB_DEF,
  loadGDBusFFI,
  VTABLE_SLOTS,
} from './gdbus-ffi';
import { loadGlibFFI } from './glib-ffi';
import {
  callMethodSync,
  emitSignal,
  nodeInfoLookupInterface,
  nodeInfoNewForXml,
  probeSessionBusUnchecked,
  registerObject,
  subscribeSignal,
  unregisterObject,
} from './linux-dbus';
import { ACTION_GROUP_PREFIX, rewireForWindow } from './gtk-menu';
import { loadGtkFFI } from './gtk-ffi';
import { loadGtkMenuFFI } from './gtk-menu-ffi';
import {
  buildEmptyPixmap,
  buildIconPixmap,
  buildToolTip,
  decodeIcon,
  type Icon,
  setGError,
  stringTuple,
} from './sni-variants';

/**
 * Tray as a StatusNotifierItem on the session bus, gated by BUNMASKA_ENABLE_LINUX_TRAY (unset in
 * CI, which gets an inert tray). Create it on the pumped main thread (the linux-dbus THREAD
 * INVARIANT). The vtable JSCallbacks are retained forever and never closed: GDBus's copy of the
 * vtable holds their raw function pointers.
 */

const OBJECT_PATH_PREFIX = '/StatusNotifierItem';
const SNI_IFACE = 'org.kde.StatusNotifierItem';
const WATCHER_NAME = 'org.kde.StatusNotifierWatcher';
const WATCHER_PATH = '/StatusNotifierWatcher';

/** Only served properties are declared, so GetAll never hits an unserved one. */
export const SNI_XML = `<node>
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

// Never freed: the vtable JSCallbacks, node infos and vtable arrays of every registered tray.
const retained: {
  callbacks: JSCallback[];
  misc: unknown[];
} = { callbacks: [], misc: [] };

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
  status: 'Active' | 'Passive';
  title: string;
  toolTip: string;
  icon: Icon | null;
  click: (() => void) | null;
  menu: { realize(): bigint } | null;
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
      return g.g_variant_new_string(cstr(state.status));
    case 'IconName':
      return g.g_variant_new_string(cstr(''));
    case 'IconPixmap':
      return state.icon === null ? buildEmptyPixmap() : buildIconPixmap(state.icon);
    case 'ToolTip':
      return buildToolTip(state.title, state.toolTip);
    case 'Menu':
      return g.g_variant_new_object_path(cstr('/NO_DBUSMENU'));
    case 'ItemIsMenu':
      return g.g_variant_new_boolean(0);
    default:
      return null;
  }
};

let trayCount = 0;
let trayPopupHost: Pointer | null = null;

const popupTrayMenu = (menu: { realize(): bigint }): void => {
  const entry = rewireForWindow(menu.realize(), () => undefined);
  if (entry === undefined) {
    return;
  }
  const gtk = loadGtkFFI().symbols;
  trayPopupHost ??= gtk.gtk_window_new();
  if (trayPopupHost === null) {
    return;
  }
  gtk.gtk_window_set_default_size(trayPopupHost, 1, 1);
  gtk.gtk_widget_set_visible(trayPopupHost, 1);
  const menuFfi = loadGtkMenuFFI().symbols;
  const popover = menuFfi.gtk_popover_menu_new_from_model(
    Number(entry.model) as unknown as Pointer,
  );
  if (popover === null) {
    return;
  }
  menuFfi.gtk_widget_set_parent(popover, trayPopupHost);
  menuFfi.gtk_widget_insert_action_group(
    popover,
    cstr(ACTION_GROUP_PREFIX),
    Number(entry.group) as unknown as Pointer,
  );
  menuFfi.gtk_popover_popup(popover);
};

/** Null on any failure. */
const createLive = (conn: Pointer, initialImage: string, appName: string): TrayInstance | null => {
  const gdbus = loadGDBusFFI();
  // One object path per tray: a second registration at a shared path fails on one connection.
  const objectPath = `${OBJECT_PATH_PREFIX}/${trayCount++}`;
  const node = nodeInfoNewForXml(SNI_XML);
  if (node === null) {
    return null; // malformed XML
  }
  const iface = nodeInfoLookupInterface(node, SNI_IFACE);
  if (iface === null) {
    return null;
  }

  const state: State = {
    id: appName,
    status: 'Active',
    title: appName,
    toolTip: '',
    icon: decodeIcon(initialImage),
    click: null,
    menu: null,
  };

  // Both handlers catch: a throw must not unwind into the GDBus dispatch.
  const getProp = new JSCallback((_c, _s, _p, _i, propName, error, _u): Pointer | null => {
    let value: Pointer | null = null;
    try {
      value = getPropertyValue(state, propName === null ? '' : new CString(propName).toString());
    } catch (error) {
      reportCallbackError(error);
      value = null;
    }
    if (value === null) {
      setGError(error, 'StatusNotifierItem property unavailable');
    }
    return value;
  }, DBUS_GET_PROPERTY_CB_DEF);

  const methodCall = new JSCallback((_c, _s, _p, _i, method, _params, invocation, _u): void => {
    try {
      const name = method === null ? '' : new CString(method).toString();
      if (name === 'Activate') {
        state.click?.();
      } else if (name === 'ContextMenu' || name === 'SecondaryActivate') {
        if (state.menu !== null) {
          popupTrayMenu(state.menu);
        }
      }
    } catch (error) {
      // A throwing click handler must not skip the reply below.
      reportCallbackError(error);
    }
    // Complete every method with an empty reply so the host is never left hanging.
    gdbus.symbols.g_dbus_method_invocation_return_value(invocation, null);
  }, DBUS_METHOD_CALL_CB_DEF);

  // Never registered, so native code holds neither: safe to close on the failure paths.
  const closeCallbacks = (): null => {
    methodCall.close();
    getProp.close();
    return null;
  };
  const mcPtr = methodCall.ptr;
  const gpPtr = getProp.ptr;
  if (mcPtr === null || gpPtr === null) {
    return closeCallbacks();
  }

  // [method_call, get_property, set_property = NULL, padding x8]: every property is read-only,
  // so GDBus rejects a Set before it would dispatch one.
  const vtable = new BigUint64Array(VTABLE_SLOTS);
  vtable[0] = BigInt(mcPtr);
  vtable[1] = BigInt(gpPtr);

  const regId = registerObject(conn, objectPath, iface, ptr(vtable));
  if (regId === 0) {
    return closeCallbacks();
  }
  retained.callbacks.push(methodCall, getProp); // load-bearing: the vtable copy points here.
  retained.misc.push(node, vtable);

  let destroyed = false;
  // Registered by object path: the watcher pairs it with our sender's unique name (the
  // libappindicator form). Absent watcher => fast null => the icon simply doesn't appear.
  const registerWithWatcher = (): void => {
    const args = stringTuple(objectPath);
    if (args === null) {
      return;
    }
    const reply = callMethodSync(
      conn,
      WATCHER_NAME,
      WATCHER_PATH,
      WATCHER_NAME,
      'RegisterStatusNotifierItem',
      args,
    );
    if (reply !== null) {
      loadGlibFFI().symbols.g_variant_unref(reply);
    }
  };
  registerWithWatcher();
  // A watcher that starts or restarts after us has no record of this item.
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
        registerWithWatcher();
      }
    },
  );

  return {
    setToolTip: (toolTip) => {
      state.toolTip = toolTip;
      emitSignal(conn, objectPath, SNI_IFACE, 'NewToolTip', null);
    },
    setTitle: (title) => {
      state.title = title;
      emitSignal(conn, objectPath, SNI_IFACE, 'NewTitle', null);
    },
    setImage: (image) => {
      state.icon = decodeIcon(image);
      emitSignal(conn, objectPath, SNI_IFACE, 'NewIcon', null); // argument-less; host re-fetches.
    },
    setContextMenu: (menu) => {
      state.menu = menu;
    },
    onClick: (callback) => {
      state.click = callback;
    },
    destroy: () => {
      if (destroyed) {
        return;
      }
      destroyed = true;
      // Hosts keep an item until our connection closes; Passive hides it (as libappindicator does).
      state.status = 'Passive';
      const passive = stringTuple('Passive');
      if (passive !== null) {
        emitSignal(conn, objectPath, SNI_IFACE, 'NewStatus', passive);
      }
      unregisterObject(conn, regId); // do NOT close the callbacks (retained forever).
    },
    isDestroyed: () => destroyed,
  };
};

export const linuxTrayBackend: TrayBackend = {
  create: (image, _options, appName = 'Bunmaska') => {
    if (!liveTrayEnabled()) {
      return inertInstance();
    }
    const conn = probeSessionBusUnchecked();
    if (conn === null) {
      return inertInstance();
    }
    return createLive(conn, image, appName) ?? inertInstance();
  },
};
