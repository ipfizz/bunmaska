import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Pointer } from 'bun:ffi';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { currentPlatform } from '../../../src/common/platform';
import { cstr } from '../../../src/main/platform/cstr';
import { runAsyncReady } from '../../../src/main/platform/linux/gasync';
import { loadGDBusFFI } from '../../../src/main/platform/linux/gdbus-ffi';
import { loadGlibFFI } from '../../../src/main/platform/linux/glib-ffi';
import { linuxMenuRealizer } from '../../../src/main/platform/linux/gtk-menu';
import { createLinuxDrain } from '../../../src/main/platform/linux/gtk-run-loop';
import {
  arrayOf,
  lookupValue,
  readArray,
  readChild,
  readString,
  tuple,
} from '../../../src/main/platform/linux/gvariant';
import { closeBusConnection, openBusConnection } from '../../../src/main/platform/linux/linux-dbus';
import { createLinuxTray } from '../../../src/main/platform/linux/sni-tray';

// The tray end to end on a throwaway bus, playing the panel's part: it reads the item's
// properties, the dbusmenu layout, clicks a menu item and watches the item leave on destroy.

const isLinux = currentPlatform() === 'linux';

type Bus = { readonly address: string; readonly stop: () => void };

const startBus = async (): Promise<Bus> => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-bus-'));
  const config = join(dir, 'bus.conf');
  writeFileSync(
    config,
    `<!DOCTYPE busconfig PUBLIC "-//freedesktop//DTD D-Bus Bus Configuration 1.0//EN"
 "http://www.freedesktop.org/standards/dbus/1.0/busconfig.dtd">
<busconfig>
  <type>session</type>
  <listen>unix:tmpdir=${dir}</listen>
  <auth>EXTERNAL</auth>
  <policy context="default">
    <allow send_destination="*" eavesdrop="true"/>
    <allow eavesdrop="true"/>
    <allow own="*"/>
  </policy>
</busconfig>
`,
  );
  const daemon = Bun.spawn(
    ['dbus-daemon', `--config-file=${config}`, '--nofork', '--print-address=1'],
    { stdout: 'pipe', stderr: 'inherit' },
  );
  const reader = daemon.stdout.getReader();
  let printed = '';
  while (!printed.includes('\n')) {
    const chunk = await reader.read();
    if (chunk.done) {
      throw new Error('dbus-daemon exited before printing its address');
    }
    printed += new TextDecoder().decode(chunk.value);
  }
  reader.releaseLock();
  return { address: printed.split('\n')[0] ?? '', stop: () => daemon.kill() };
};

const drain = isLinux ? createLinuxDrain() : () => undefined;

/** Pumps GLib until `promise` settles; the replies arrive on the pumped context. */
const pumped = async <T>(promise: Promise<T>, budgetMs = 5000): Promise<T> => {
  let settled = false;
  promise.then(
    () => {
      settled = true;
    },
    () => {
      settled = true;
    },
  );
  for (let waited = 0; !settled && waited < budgetMs; waited += 20) {
    drain();
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  if (!settled) {
    throw new Error(`no reply within ${budgetMs} ms`);
  }
  return promise;
};

const g = () => loadGlibFFI().symbols;
const string = (value: string) => g().g_variant_new_string(cstr(value));
const int32 = (value: number) => g().g_variant_new_int32(value);

/** An async call (a sync one would wait on the very context that serves the reply). */
const call = (
  conn: Pointer,
  destination: string,
  path: string,
  iface: string,
  method: string,
  args: Pointer | null,
): Promise<Pointer> =>
  pumped(
    runAsyncReady(
      (callback) =>
        loadGDBusFFI().symbols.g_dbus_connection_call(
          conn,
          cstr(destination),
          cstr(path),
          cstr(iface),
          cstr(method),
          args,
          null,
          0,
          5000,
          null,
          callback,
          null,
        ),
      (result) => {
        const reply = loadGDBusFFI().symbols.g_dbus_connection_call_finish(conn, result, null);
        if (reply === null) {
          throw new Error(`${iface}.${method} failed`);
        }
        return reply;
      },
    ),
  );

/** Reads `reply` and unrefs it. */
const read = <T>(reply: Pointer, readReply: (reply: Pointer) => T): T => {
  try {
    return readReply(reply);
  } finally {
    g().g_variant_unref(reply);
  }
};

describe.skipIf(!isLinux)('Linux tray over D-Bus (a private bus)', () => {
  let bus: Bus;
  let client: Pointer;

  beforeAll(async () => {
    bus = await startBus();
    const conn = openBusConnection(bus.address);
    if (conn === null) {
      throw new Error(`could not connect to the test bus at ${bus.address}`);
    }
    client = conn;
  });

  afterAll(() => {
    closeBusConnection(client);
    bus.stop();
  });

  /** Every other connection on the test bus: the trays. */
  const trayNames = async (): Promise<string[]> => {
    const own = loadGDBusFFI().symbols.g_dbus_connection_get_unique_name(client)?.toString();
    const reply = await call(
      client,
      'org.freedesktop.DBus',
      '/org/freedesktop/DBus',
      'org.freedesktop.DBus',
      'ListNames',
      null,
    );
    const names = read(reply, (r) => readChild(r, 0, 'as', (l) => readArray(l, 's', readString)));
    return (names ?? []).filter((name) => name.startsWith(':') && name !== own);
  };

  test('serves the item and its menu, runs a menu click and leaves the bus on destroy', async () => {
    let clicks = 0;
    const tray = createLinuxTray('/nonexistent/icon.png', 'Bunmaska Test', bus.address);
    const [name] = await trayNames();
    if (name === undefined) {
      throw new Error('the tray never connected to the test bus');
    }

    const all = await call(
      client,
      name,
      '/StatusNotifierItem',
      'org.freedesktop.DBus.Properties',
      'GetAll',
      tuple(string('org.kde.StatusNotifierItem')),
    );
    const item = read(all, (r) =>
      readChild(r, 0, 'a{sv}', (dict) => ({
        id: lookupValue(dict, 'Id', 's', readString),
        menu: lookupValue(dict, 'Menu', 'o', readString),
      })),
    );
    expect(item).toEqual({ id: 'Bunmaska Test', menu: '/MenuBar' });

    tray.setContextMenu({
      realize: () =>
        linuxMenuRealizer.realize([
          { label: '&Open', type: 'normal', enabled: true, onClick: () => (clicks += 1) },
          { label: '', type: 'separator', enabled: true },
          { label: 'Wrap', type: 'checkbox', enabled: true, checked: true, onClick: () => 0 },
        ]),
    });
    const layout = await call(
      client,
      name,
      '/MenuBar',
      'com.canonical.dbusmenu',
      'GetLayout',
      tuple(int32(0), int32(-1), arrayOf('as', [])),
    );
    const labelOf = (node: Pointer) =>
      readChild(node, 1, 'a{sv}', (dict) => lookupValue(dict, 'label', 's', readString)) ??
      readChild(node, 1, 'a{sv}', (dict) => lookupValue(dict, 'type', 's', readString));
    const labels = read(layout, (r) =>
      readChild(r, 1, '(ia{sv}av)', (root) =>
        readChild(root, 2, 'av', (children) =>
          readArray(children, 'v', (boxed) => readChild(boxed, 0, '(ia{sv}av)', labelOf)),
        ),
      ),
    );
    expect(labels).toEqual(['_Open', 'separator', 'Wrap']);

    const event = tuple(
      int32(1),
      string('clicked'),
      g().g_variant_new_variant(int32(0)),
      g().g_variant_new_uint32(0),
    );
    read(await call(client, name, '/MenuBar', 'com.canonical.dbusmenu', 'Event', event), () => 0);
    expect(clicks).toBe(1);

    tray.destroy();
    let present = true;
    for (let tries = 0; present && tries < 50; tries += 1) {
      await pumped(new Promise((resolve) => setTimeout(resolve, 100)));
      present = (await trayNames()).includes(name);
    }
    expect(present).toBe(false);
  }, 30000);

  test('a bus it cannot reach leaves an inert tray', () => {
    const tray = createLinuxTray('/nonexistent/icon.png', 'Inert', 'unix:path=/nonexistent/bus');
    expect(() => tray.setToolTip('hi')).not.toThrow();
    tray.destroy();
    expect(tray.isDestroyed()).toBe(true);
  });
});
