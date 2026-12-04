import { JSCallback, type Pointer, ptr, toArrayBuffer } from 'bun:ffi';
import { reportCallbackError } from '../../../common/report-error';
import { cstr } from '../cstr';
import {
  DBUS_GET_PROPERTY_CB_DEF,
  DBUS_METHOD_CALL_CB_DEF,
  loadGDBusFFI,
  VTABLE_SLOTS,
} from './gdbus-ffi';
import { loadGlibFFI, readBorrowedString } from './glib-ffi';

// Serving D-Bus objects (the tray's item and menu). Handlers run on the pumped thread, during the
// pump's GMainContext iterations (D037).

/** Thrown by a method handler to answer with this D-Bus error instead of a reply. */
export class DBusReplyError extends Error {
  readonly errorName: string;

  constructor(errorName: string, message: string) {
    super(message);
    this.errorName = errorName;
  }
}

/** A property's floating GVariant, or null when it has none. */
export type PropertyHandler = (name: string) => Pointer | null;
/** A method's floating reply tuple, or null for a method with no out-args. */
export type MethodHandler = (method: string, parameters: Pointer) => Pointer | null;

/** Parsed once per XML and kept forever: every registration refs its interface info. */
const nodeInfos = new Map<string, Pointer>();
/** Never freed: GDBus's copy of each vtable holds these thunks' raw function pointers. */
const retained: unknown[] = [];

const interfaceInfo = (xml: string, name: string): Pointer | null => {
  const gdbus = loadGDBusFFI().symbols;
  let node = nodeInfos.get(xml) ?? null;
  if (node === null) {
    node = gdbus.g_dbus_node_info_new_for_xml(cstr(xml), null);
    if (node === null) {
      return null;
    }
    nodeInfos.set(xml, node);
  }
  return gdbus.g_dbus_node_info_lookup_interface(node, cstr(name));
};

/** Fill a getter's `GError**`: GDBus g_asserts (aborts) on a NULL Get value without one. */
const setGError = (out: Pointer | null, message: string): void => {
  if (out === null) {
    return; // GetAll passes NULL and skips the property.
  }
  const g = loadGlibFFI().symbols;
  const domain = g.g_quark_from_string(cstr('bunmaska-dbus'));
  const gerror = g.g_error_new_literal(domain, 0, cstr(message));
  new BigUint64Array(toArrayBuffer(out, 0, 8))[0] = BigInt(gerror ?? 0);
};

/**
 * Serves interface `name` of `xml` at `path`; returns the registration id, or 0. Every method
 * call gets exactly one answer, and no throw unwinds into GDBus's dispatch.
 */
export const exportObject = (
  conn: Pointer,
  path: string,
  xml: string,
  name: string,
  getProperty: PropertyHandler,
  callMethod: MethodHandler,
): number => {
  const iface = interfaceInfo(xml, name);
  if (iface === null) {
    return 0;
  }
  const gdbus = loadGDBusFFI().symbols;
  const getter = new JSCallback((_c, _s, _p, _i, property, error, _u): Pointer | null => {
    let value: Pointer | null = null;
    try {
      value = getProperty(readBorrowedString(property));
    } catch (cause) {
      reportCallbackError(cause);
    }
    if (value === null) {
      setGError(error, `${name} property unavailable`);
    }
    return value;
  }, DBUS_GET_PROPERTY_CB_DEF);
  const method = new JSCallback((_c, _s, _p, _i, member, parameters, invocation, _u): void => {
    let reply: Pointer | null = null;
    let failure: DBusReplyError | null = null;
    try {
      reply = callMethod(readBorrowedString(member), parameters);
    } catch (cause) {
      if (!(cause instanceof DBusReplyError)) {
        reportCallbackError(cause);
      }
      failure =
        cause instanceof DBusReplyError
          ? cause
          : new DBusReplyError('org.freedesktop.DBus.Error.Failed', 'the handler threw');
    }
    if (failure === null) {
      gdbus.g_dbus_method_invocation_return_value(invocation, reply);
    } else {
      gdbus.g_dbus_method_invocation_return_dbus_error(
        invocation,
        cstr(failure.errorName),
        cstr(failure.message),
      );
    }
  }, DBUS_METHOD_CALL_CB_DEF);
  if (method.ptr === null || getter.ptr === null) {
    method.close(); // never registered, so native code holds neither
    getter.close();
    return 0;
  }
  // [method_call, get_property, set_property = NULL, padding x8]: properties are read-only, so
  // GDBus refuses a Set before it would dispatch one.
  const vtable = new BigUint64Array(VTABLE_SLOTS);
  vtable[0] = BigInt(method.ptr);
  vtable[1] = BigInt(getter.ptr);
  const id = gdbus.g_dbus_connection_register_object(
    conn,
    cstr(path),
    iface,
    ptr(vtable),
    null,
    null,
    null,
  );
  if (id === 0) {
    method.close();
    getter.close();
    return 0;
  }
  retained.push(method, getter, vtable);
  return id;
};

/** Broadcast. `parameters` (floating, or null for no arguments) is CONSUMED. */
export const emitSignal = (
  conn: Pointer,
  objectPath: string,
  iface: string,
  signalName: string,
  parameters: Pointer | null,
): void => {
  loadGDBusFFI().symbols.g_dbus_connection_emit_signal(
    conn,
    null, // no destination
    cstr(objectPath),
    cstr(iface),
    cstr(signalName),
    parameters,
    null,
  );
};
