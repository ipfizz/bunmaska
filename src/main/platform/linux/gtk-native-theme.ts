import { type JSCallback, type Pointer, ptr } from 'bun:ffi';
import { cstr } from '../cstr';
import { loadGlibFFI, readBorrowedString } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { loadGtkFFI } from './gtk-ffi';
import { connectSignal, makeNotifyCallback } from './gtk-signals';
import { readChild, readString, readUint32, tuple } from './gvariant';
import { callMethodSync, getSessionBus, replyChild, subscribeSignal } from './linux-dbus';

// GNOME and KDE keep their dark style in the settings portal's color-scheme, which GTK below 4.20
// never maps onto GtkSettings: prefer-dark is only an app's own wish (settings.ini), and a "-dark"
// theme name is how X11 desktops without the portal say it.

const PREFER_DARK = 'gtk-application-prefer-dark-theme';
const THEME_NAME = 'gtk-theme-name';
const PORTAL = 'org.freedesktop.portal.Desktop';
const PORTAL_PATH = '/org/freedesktop/portal/desktop';
const SETTINGS_IFACE = 'org.freedesktop.portal.Settings';
const APPEARANCE = 'org.freedesktop.appearance';
const COLOR_SCHEME = 'color-scheme';

export type DarkHints = {
  /** The portal's color-scheme: 1 prefers dark, 2 prefers light, 0 has no preference. */
  readonly colorScheme: number | null;
  readonly preferDark: boolean;
  readonly themeName: string;
};

export const prefersDark = ({ colorScheme, preferDark, themeName }: DarkHints): boolean =>
  colorScheme === 1 || (colorScheme !== 2 && (preferDark || /-dark$/i.test(themeName)));

/** `Read` boxes the value once more than `SettingChanged` does. */
const unboxScheme = (boxed: Pointer): number | null =>
  readChild(boxed, 0, 'u', readUint32) ??
  readChild(boxed, 0, 'v', (inner) => readChild(inner, 0, 'u', readUint32));

const appearanceListeners: Array<() => void> = [];

/** Undefined until first read; the portal's answer after that, kept fresh by SettingChanged. */
let portal: { colorScheme: number | null } | undefined;

/** One bounded call, the first time only (D038); null without a portal. */
const portalColorScheme = (): number | null => {
  if (portal !== undefined) {
    return portal.colorScheme;
  }
  const state: { colorScheme: number | null } = { colorScheme: null };
  portal = state;
  const bus = getSessionBus();
  if (bus === null) {
    return null;
  }
  const match = {
    sender: PORTAL,
    interface: SETTINGS_IFACE,
    member: 'SettingChanged',
    path: PORTAL_PATH,
    arg0: APPEARANCE,
  };
  subscribeSignal(bus, match, (event) => {
    if (readChild(event.parameters, 1, 's', readString) !== COLOR_SCHEME) {
      return;
    }
    state.colorScheme = readChild(event.parameters, 2, 'v', unboxScheme);
    for (const listener of appearanceListeners) {
      listener();
    }
  });
  const glib = loadGlibFFI().symbols;
  const args = tuple(
    glib.g_variant_new_string(cstr(APPEARANCE)),
    glib.g_variant_new_string(cstr(COLOR_SCHEME)),
  );
  const reply = callMethodSync(bus, PORTAL, PORTAL_PATH, SETTINGS_IFACE, 'Read', args);
  state.colorScheme = replyChild(reply, 'v', unboxScheme);
  return state.colorScheme;
};

/** One GtkSettings property through g_object_get's (object, name, &out, NULL) form. */
const readSetting = (settings: Pointer, name: string, out: Int32Array | BigUint64Array): void => {
  loadGObjectFFI().symbols.g_object_get(settings, cstr(name), ptr(out), null);
};

export const shouldUseDarkColors = (): boolean => {
  const colorScheme = portalColorScheme();
  const settings = loadGtkFFI().symbols.gtk_settings_get_default();
  if (settings === null) {
    return prefersDark({ colorScheme, preferDark: false, themeName: '' });
  }
  const preferDark = new Int32Array(1);
  readSetting(settings, PREFER_DARK, preferDark);
  const theme = new BigUint64Array(1);
  readSetting(settings, THEME_NAME, theme);
  const address = Number(theme[0] ?? 0n);
  const themeName = address === 0 ? '' : readBorrowedString(address as unknown as Pointer);
  if (address !== 0) {
    loadGlibFFI().symbols.g_free(address as unknown as Pointer); // g_object_get copies strings
  }
  return prefersDark({ colorScheme, preferDark: preferDark[0] !== 0, themeName });
};

// The settings object outlives the app: its callbacks stay reachable forever, or GObject calls a freed thunk.
const retainedThemeCallbacks: JSCallback[] = [];

export const observeAppearanceChange = (onChange: () => void): void => {
  appearanceListeners.push(onChange);
  portalColorScheme();
  const settings = loadGtkFFI().symbols.gtk_settings_get_default();
  if (settings === null) {
    return;
  }
  for (const property of [PREFER_DARK, THEME_NAME]) {
    const callback = makeNotifyCallback(onChange);
    connectSignal(settings, `notify::${property}`, callback);
    retainedThemeCallbacks.push(callback);
  }
};
