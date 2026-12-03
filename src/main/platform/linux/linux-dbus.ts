import { JSCallback, type Pointer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { reportCallbackError } from '../../../common/report-error';
import { cstr } from '../cstr';
import {
  DBUS_CALL_TIMEOUT_MS,
  DBUS_SIGNAL_CB_DEF,
  G_BUS_TYPE_SESSION,
  G_BUS_TYPE_SYSTEM,
  G_DBUS_CALL_FLAGS_NONE,
  G_DBUS_CONNECTION_FLAGS_BUS_CLIENT,
  G_DBUS_SIGNAL_FLAGS_NONE,
  loadGDBusFFI,
} from './gdbus-ffi';
import { loadGlibFFI, readBorrowedString } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { readArray, readBoolean, readChild, readString, tuple } from './gvariant';

/**
 * GDBus primitives (D037, D038). Never block the pumped thread on a reply only our GMainContext
 * can deliver (the D033 hang): signals dispatch during pump iterations, and callMethodSync's
 * bounded call_sync is answered on GDBus's worker thread. THREAD INVARIANT: subscribe on the
 * pumped main thread with no thread-default context pushed, or signals dispatch to a context
 * the pump never iterates and silently never fire.
 */

/** An omitted field matches anything. */
export type SignalMatch = {
  readonly sender?: string;
  readonly interface?: string;
  readonly member?: string;
  readonly path?: string;
  readonly arg0?: string;
};

export type SignalEvent = {
  readonly signalName: string;
  /** BORROWED tuple: read it synchronously, never unref it. */
  readonly parameters: Pointer;
};

/** A Linux feature that talks to the desktop over D-Bus or to its keyring. */
export type LinuxBusFeature = 'TRAY' | 'POWER' | 'POWER_BLOCKER' | 'KEYRING';

/**
 * On by default now that every call they make is bounded or asynchronous (D037, D038);
 * `BUNMASKA_ENABLE_LINUX_<feature>=0` turns one off, an internal escape hatch (D041).
 */
export const linuxFeatureEnabled = (feature: LinuxBusFeature): boolean =>
  process.env[`BUNMASKA_ENABLE_LINUX_${feature}`] !== '0';

/** `undefined` until probed; `null` when absent or disabled. */
const cache: { systemBus: Pointer | null | undefined } = { systemBus: undefined };

/** Subscriptions are permanent, so their callbacks are retained forever and never closed. */
const retainedSubscriptionCallbacks: JSCallback[] = [];

/** Bypasses the feature switch so a test can prove the probe returns fast; null without a bus. */
export const probeSystemBusUnchecked = (): Pointer | null => {
  const gdbus = loadGDBusFFI();
  try {
    // NULL GError**: a NULL return already means no bus.
    return gdbus.symbols.g_bus_get_sync(G_BUS_TYPE_SYSTEM, null, null);
  } catch {
    return null;
  }
};

/**
 * Null when the POWER feature is off or there is no bus. g_bus_get_sync blocks on socket I/O but
 * never needs the pump; the result, null included, is cached so it runs once.
 */
export const getSystemBus = (): Pointer | null => {
  if (cache.systemBus !== undefined) {
    return cache.systemBus;
  }
  const conn = linuxFeatureEnabled('POWER') ? probeSystemBusUnchecked() : null;
  cache.systemBus = conn;
  return conn;
};

/** Permanent; returns the subscription id. A throwing `cb` is swallowed. */
export const subscribeSignal = (
  conn: Pointer,
  match: SignalMatch,
  cb: (event: SignalEvent) => void,
): number => {
  const gdbus = loadGDBusFFI();
  const callback = new JSCallback(
    (
      _connection: Pointer,
      _senderName: Pointer,
      _objectPath: Pointer,
      _interfaceName: Pointer,
      signalName: Pointer,
      parameters: Pointer,
      _userData: Pointer,
    ): void => {
      try {
        cb({
          signalName: readBorrowedString(signalName),
          parameters,
        });
      } catch (error) {
        // A throw must not unwind into the GMainContext dispatch.
        reportCallbackError(error);
      }
    },
    DBUS_SIGNAL_CB_DEF,
  );
  const cbPtr = callback.ptr;
  if (cbPtr === null) {
    throw new FFIError('Failed to allocate a GDBusSignalCallback thunk');
  }
  retainedSubscriptionCallbacks.push(callback);
  return gdbus.symbols.g_dbus_connection_signal_subscribe(
    conn,
    match.sender === undefined ? null : cstr(match.sender),
    match.interface === undefined ? null : cstr(match.interface),
    match.member === undefined ? null : cstr(match.member),
    match.path === undefined ? null : cstr(match.path),
    match.arg0 === undefined ? null : cstr(match.arg0),
    G_DBUS_SIGNAL_FLAGS_NONE,
    cbPtr,
    null,
    null,
  );
};

/** Test-only. */
export const resetSystemBusCacheForTesting = (): void => {
  cache.systemBus = undefined;
};

const sessionCache: { sessionBus: Pointer | null | undefined } = { sessionBus: undefined };

/** Uncached; null without a bus. */
export const probeSessionBusUnchecked = (): Pointer | null => {
  const gdbus = loadGDBusFFI();
  try {
    return gdbus.symbols.g_bus_get_sync(G_BUS_TYPE_SESSION, null, null);
  } catch {
    return null;
  }
};

/** The shared session bus, null without one; probed once. */
export const getSessionBus = (): Pointer | null => {
  if (sessionCache.sessionBus !== undefined) {
    return sessionCache.sessionBus;
  }
  const conn = probeSessionBusUnchecked();
  sessionCache.sessionBus = conn;
  return conn;
};

/**
 * Blocks for at most DBUS_CALL_TIMEOUT_MS. `parameters` (floating, or null) is CONSUMED; the
 * reply is transfer-full (the caller unrefs it), or null on any failure.
 */
export const callMethodSync = (
  conn: Pointer,
  busName: string,
  objectPath: string,
  iface: string,
  method: string,
  parameters: Pointer | null,
): Pointer | null => {
  const gdbus = loadGDBusFFI();
  try {
    return gdbus.symbols.g_dbus_connection_call_sync(
      conn,
      cstr(busName),
      cstr(objectPath),
      cstr(iface),
      cstr(method),
      parameters,
      null, // reply_type
      G_DBUS_CALL_FLAGS_NONE,
      DBUS_CALL_TIMEOUT_MS,
      null, // cancellable
      null, // error: a NULL return already means failure
    );
  } catch {
    return null;
  }
};

/** Test-only. */
export const resetSessionBusCacheForTesting = (): void => {
  sessionCache.sessionBus = undefined;
};

const DBUS = 'org.freedesktop.DBus';

/** A call reply's first child when it has `type` (see readChild), else null; unrefs `reply`. */
export const replyChild = <T>(
  reply: Pointer | null,
  type: string,
  read: (child: Pointer) => T,
): T | null => {
  if (reply === null) {
    return null;
  }
  try {
    return readChild(reply, 0, type, read);
  } finally {
    loadGlibFFI().symbols.g_variant_unref(reply);
  }
};

/** Whether `name` is owned now or startable by D-Bus activation: two bounded daemon calls. */
export const busNameAvailable = (conn: Pointer, name: string): boolean => {
  const glib = loadGlibFFI().symbols;
  const call = (method: string, parameters: Pointer | null): Pointer | null =>
    callMethodSync(conn, DBUS, '/org/freedesktop/DBus', DBUS, method, parameters);
  const args = tuple(glib.g_variant_new_string(cstr(name)));
  if (args !== null && replyChild(call('NameHasOwner', args), 'b', readBoolean) === true) {
    return true;
  }
  return (
    replyChild(call('ListActivatableNames', null), 'as', (list) =>
      readArray(list, 's', readString).includes(name),
    ) === true
  );
};

/**
 * A private bus connection to `address` (default: the session bus), or null without one. Unlike
 * g_bus_get_sync's shared connection, closing it makes the bus drop every name, object and match
 * it held, and losing the bus does not exit the process.
 */
export const openBusConnection = (address?: string): Pointer | null => {
  const gdbus = loadGDBusFFI().symbols;
  try {
    let target = address;
    if (target === undefined) {
      const found = gdbus.g_dbus_address_get_for_bus_sync(G_BUS_TYPE_SESSION, null, null);
      if (found === null) {
        return null;
      }
      target = readBorrowedString(found);
      loadGlibFFI().symbols.g_free(found);
    }
    return gdbus.g_dbus_connection_new_for_address_sync(
      cstr(target),
      G_DBUS_CONNECTION_FLAGS_BUS_CLIENT,
      null,
      null,
      null,
    );
  } catch {
    return null;
  }
};

/** Closes and releases a connection from {@link openBusConnection}. */
export const closeBusConnection = (conn: Pointer): void => {
  loadGDBusFFI().symbols.g_dbus_connection_close(conn, null, null, null);
  loadGObjectFFI().symbols.g_object_unref(conn); // the close keeps its own ref until it is done
};

/** Sent with NO_REPLY_EXPECTED, so nothing waits. `parameters` (floating, or null) is CONSUMED. */
export const callNoReply = (
  conn: Pointer,
  busName: string,
  objectPath: string,
  iface: string,
  method: string,
  parameters: Pointer | null,
): void => {
  loadGDBusFFI().symbols.g_dbus_connection_call(
    conn,
    cstr(busName),
    cstr(objectPath),
    cstr(iface),
    cstr(method),
    parameters,
    null,
    G_DBUS_CALL_FLAGS_NONE,
    DBUS_CALL_TIMEOUT_MS,
    null,
    null,
    null,
  );
};
