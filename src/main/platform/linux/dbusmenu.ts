import type { Pointer } from 'bun:ffi';
import type { NativeMenuItemSpec } from '../services';
import { cstr } from '../cstr';
import { DBusReplyError, emitSignal, exportObject } from './dbus-export';
import {
  buildMenuLayout,
  type MenuItemNode,
  type MenuLayout,
  type MenuProperty,
  menuItemProperties,
} from './dbusmenu-layout';
import { loadGlibFFI } from './glib-ffi';
import { arrayOf, readArray, readChild, readInt32, readString, tuple } from './gvariant';

// A tray's context menu as com.canonical.dbusmenu, which hosts draw next to the icon themselves.

const DBUSMENU_IFACE = 'com.canonical.dbusmenu';
const INVALID_ARGS = 'org.freedesktop.DBus.Error.InvalidArgs';

const DBUSMENU_XML = `<node>
 <interface name="com.canonical.dbusmenu">
  <property name="Version" type="u" access="read"/>
  <property name="TextDirection" type="s" access="read"/>
  <property name="Status" type="s" access="read"/>
  <property name="IconThemePath" type="as" access="read"/>
  <method name="GetLayout">
   <arg type="i" name="parentId" direction="in"/>
   <arg type="i" name="recursionDepth" direction="in"/>
   <arg type="as" name="propertyNames" direction="in"/>
   <arg type="u" name="revision" direction="out"/>
   <arg type="(ia{sv}av)" name="layout" direction="out"/>
  </method>
  <method name="GetGroupProperties">
   <arg type="ai" name="ids" direction="in"/>
   <arg type="as" name="propertyNames" direction="in"/>
   <arg type="a(ia{sv})" name="properties" direction="out"/>
  </method>
  <method name="GetProperty">
   <arg type="i" name="id" direction="in"/>
   <arg type="s" name="name" direction="in"/>
   <arg type="v" name="value" direction="out"/>
  </method>
  <method name="Event">
   <arg type="i" name="id" direction="in"/>
   <arg type="s" name="eventId" direction="in"/>
   <arg type="v" name="data" direction="in"/>
   <arg type="u" name="timestamp" direction="in"/>
  </method>
  <method name="EventGroup">
   <arg type="a(isvu)" name="events" direction="in"/>
   <arg type="ai" name="idErrors" direction="out"/>
  </method>
  <method name="AboutToShow">
   <arg type="i" name="id" direction="in"/>
   <arg type="b" name="needUpdate" direction="out"/>
  </method>
  <method name="AboutToShowGroup">
   <arg type="ai" name="ids" direction="in"/>
   <arg type="ai" name="updatesNeeded" direction="out"/>
   <arg type="ai" name="idErrors" direction="out"/>
  </method>
  <signal name="LayoutUpdated">
   <arg type="u" name="revision"/>
   <arg type="i" name="parent"/>
  </signal>
 </interface>
</node>`;

const glib = () => loadGlibFFI().symbols;

const value = (property: MenuProperty): Pointer | null => {
  const g = glib();
  if (property.type === 's') {
    return g.g_variant_new_string(cstr(property.value));
  }
  return property.type === 'b'
    ? g.g_variant_new_boolean(property.value ? 1 : 0)
    : g.g_variant_new_int32(property.value);
};

/** `a{sv}` */
const propertyDict = (node: MenuItemNode): Pointer | null =>
  arrayOf(
    'a{sv}',
    [...menuItemProperties(node)].map(([key, property]) =>
      glib().g_variant_new_dict_entry(
        glib().g_variant_new_string(cstr(key)),
        glib().g_variant_new_variant(value(property)),
      ),
    ),
  );

const nodeOf = (layout: MenuLayout, id: number): MenuItemNode => {
  const node = layout.get(id);
  if (node === undefined) {
    throw new DBusReplyError(INVALID_ARGS, `no menu item ${id}`);
  }
  return node;
};

/** `(ia{sv}av)`, children down to `depth` levels (-1: all). */
const layoutTree = (layout: MenuLayout, node: MenuItemNode, depth: number): Pointer | null =>
  tuple(
    glib().g_variant_new_int32(node.id),
    propertyDict(node),
    arrayOf(
      'av',
      depth === 0
        ? []
        : node.children.map((id) =>
            glib().g_variant_new_variant(layoutTree(layout, nodeOf(layout, id), depth - 1)),
          ),
    ),
  );

const intArg = (parameters: Pointer, index: number): number =>
  readChild(parameters, index, 'i', readInt32) ?? 0;

const ids = (parameters: Pointer, index: number): number[] =>
  readChild(parameters, index, 'ai', (list) => readArray(list, 'i', readInt32)) ?? [];

export type DbusMenu = {
  /** Replaces the whole menu; `[]` serves an empty one. */
  setItems(items: ReadonlyArray<NativeMenuItemSpec>): void;
};

/** Serves an empty menu at `path` until {@link DbusMenu.setItems}; null if the export failed. */
export const exportDbusMenu = (conn: Pointer, path: string): DbusMenu | null => {
  let layout = buildMenuLayout([]);
  let revision = 1;
  const changed = (): void => {
    revision += 1;
    const g = glib();
    const args = tuple(g.g_variant_new_uint32(revision), g.g_variant_new_int32(0));
    emitSignal(conn, path, DBUSMENU_IFACE, 'LayoutUpdated', args);
  };
  /** False for an unknown id. A check mark moved by the click is re-read through LayoutUpdated. */
  const clicked = (id: number, eventId: string): boolean => {
    const node = layout.get(id);
    if (node === undefined) {
      return false;
    }
    if (eventId === 'clicked' && node.spec?.onClick !== undefined) {
      try {
        node.spec.onClick();
      } finally {
        if (node.spec.type === 'checkbox' || node.spec.type === 'radio') {
          changed();
        }
      }
    }
    return true;
  };
  const property = (name: string): Pointer | null => {
    const g = glib();
    switch (name) {
      case 'Version':
        return g.g_variant_new_uint32(3);
      case 'TextDirection':
        return g.g_variant_new_string(cstr('ltr'));
      case 'Status':
        return g.g_variant_new_string(cstr('normal'));
      case 'IconThemePath':
        return arrayOf('as', []);
      default:
        return null;
    }
  };
  const call = (method: string, parameters: Pointer): Pointer | null => {
    switch (method) {
      case 'GetLayout': {
        const root = nodeOf(layout, intArg(parameters, 0));
        const tree = layoutTree(layout, root, intArg(parameters, 1));
        return tuple(glib().g_variant_new_uint32(revision), tree);
      }
      case 'GetGroupProperties': {
        const wanted = ids(parameters, 0);
        const nodes = [...layout.values()].filter(
          (node) => wanted.length === 0 || wanted.includes(node.id),
        );
        const entries = nodes.map((node) =>
          tuple(glib().g_variant_new_int32(node.id), propertyDict(node)),
        );
        return tuple(arrayOf('a(ia{sv})', entries));
      }
      case 'GetProperty': {
        const name = readChild(parameters, 1, 's', readString) ?? '';
        const found = menuItemProperties(nodeOf(layout, intArg(parameters, 0))).get(name);
        if (found === undefined) {
          throw new DBusReplyError(INVALID_ARGS, `no property ${name}`);
        }
        return tuple(glib().g_variant_new_variant(value(found)));
      }
      case 'Event': {
        const id = intArg(parameters, 0);
        if (!clicked(id, readChild(parameters, 1, 's', readString) ?? '')) {
          throw new DBusReplyError(INVALID_ARGS, `no menu item ${id}`);
        }
        return null;
      }
      case 'EventGroup': {
        const events =
          readChild(parameters, 0, 'a(isvu)', (list) =>
            readArray(list, '(isvu)', (event) => ({
              id: intArg(event, 0),
              eventId: readChild(event, 1, 's', readString) ?? '',
            })),
          ) ?? [];
        const unknown = events.filter((event) => !clicked(event.id, event.eventId));
        return tuple(
          arrayOf(
            'ai',
            unknown.map((event) => glib().g_variant_new_int32(event.id)),
          ),
        );
      }
      case 'AboutToShow':
        return tuple(glib().g_variant_new_boolean(0));
      case 'AboutToShowGroup':
        return tuple(arrayOf('ai', []), arrayOf('ai', []));
      default:
        throw new DBusReplyError('org.freedesktop.DBus.Error.UnknownMethod', method);
    }
  };
  if (exportObject(conn, path, DBUSMENU_XML, DBUSMENU_IFACE, property, call) === 0) {
    return null;
  }
  return {
    setItems: (items) => {
      layout = buildMenuLayout(items);
      changed();
    },
  };
};
