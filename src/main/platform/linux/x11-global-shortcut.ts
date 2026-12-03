import { CFunction, JSCallback, type Pointer, ptr } from 'bun:ffi';
import { parseAccelerator } from '../../../common/accelerator';
import { createLogger } from '../../../common/logger';
import type { GlobalShortcutBackend } from '../services';
import { cstr } from '../cstr';
import { loadX11FFI } from './x11-ffi';
import {
  KEY_PRESS,
  x11KeysymName,
  x11ModifierMask,
  XEVENT_BUFFER_SIZE,
  XEVENT_TYPE_OFFSET,
  XKEY_KEYCODE_OFFSET,
  GRAB_VARIANTS,
  withShiftLevel,
  x11StateMatches,
  XKEY_STATE_OFFSET,
} from './x11-keymap';

// X11 only: grabs live on a dedicated display that gtk-run-loop polls; Wayland sessions report
// unsupported. ponytail: Wayland needs the org.freedesktop.portal.GlobalShortcuts portal.

type Grab = { readonly keycode: number; readonly modifiers: number };
type Registration = Grab & { readonly callback: () => void };

const log = createLogger('global-shortcut');
let display: Pointer | null | undefined;
let displayFailed = false;
let waylandWarned = false;
let rootWindow = 0n;
const registrations: Registration[] = [];
const eventBuffer = new Uint8Array(XEVENT_BUFFER_SIZE);
const eventView = new DataView(eventBuffer.buffer);
let errorTrap: JSCallback | undefined;
let grabFailed = false;

/**
 * Record and swallow X errors on the grab display: a BadAccess for a key another client
 * holds would otherwise reach Xlib's default handler, which exit(1)s the app. Errors on
 * any other display chain to the previous handler. Never closed (Xlib keeps the pointer).
 */
const installErrorTrap = (x11: ReturnType<typeof loadX11FFI>): void => {
  let previous: CallableFunction | undefined;
  errorTrap = new JSCallback(
    (dpy: Pointer | null, event: Pointer | null): number => {
      if (dpy === display) {
        grabFailed = true;
        return 0;
      }
      return previous === undefined ? 0 : Number(previous(dpy, event));
    },
    { args: ['ptr', 'ptr'], returns: 'i32' },
  );
  const prior = x11.symbols.XSetErrorHandler(errorTrap.ptr);
  if (prior !== null) {
    previous = CFunction({ ptr: prior, args: ['ptr', 'ptr'], returns: 'i32' });
  }
};

/** XWayland root grabs never see keys routed to native Wayland clients, so Wayland is unsupported. */
export const isWaylandSession = (env: Readonly<Record<string, string | undefined>>): boolean =>
  Boolean(env['WAYLAND_DISPLAY']) || env['XDG_SESSION_TYPE'] === 'wayland';

const ensureDisplay = (): Pointer | null => {
  if (display !== undefined) {
    return display;
  }
  if (displayFailed) {
    return null;
  }
  if (isWaylandSession(process.env)) {
    displayFailed = true;
    return null;
  }
  try {
    const x11 = loadX11FFI();
    const dpy = x11.symbols.XOpenDisplay(null);
    if (dpy === null) {
      displayFailed = true;
      return null;
    }
    display = dpy;
    installErrorTrap(x11);
    rootWindow = x11.symbols.XDefaultRootWindow(dpy);
    return dpy;
  } catch {
    displayFailed = true;
    return null;
  }
};

/** The keycode+modifier combo `accelerator` grabs, or undefined when X cannot express it. */
const resolveGrab = (accelerator: string, dpy: Pointer): Grab | undefined => {
  const parsed = parseAccelerator(accelerator, 'linux');
  const keysymName = parsed === undefined ? undefined : x11KeysymName(parsed.key);
  if (parsed === undefined || keysymName === undefined) {
    return undefined;
  }
  const x11 = loadX11FFI().symbols;
  const keysym = x11.XStringToKeysym(cstr(keysymName));
  const keycode = keysym === 0n ? 0 : x11.XKeysymToKeycode(dpy, keysym);
  if (keycode === 0) {
    return undefined;
  }
  const levels = [0, 1].map((level) => Number(x11.XkbKeycodeToKeysym(dpy, keycode, 0, level)));
  const modifiers = withShiftLevel(x11ModifierMask(parsed), Number(keysym), [
    levels[0] ?? 0,
    levels[1] ?? 0,
  ]);
  return { keycode, modifiers };
};

const findRegistration = (grab: Grab): number =>
  registrations.findIndex((r) => r.keycode === grab.keycode && r.modifiers === grab.modifiers);

const ungrab = (dpy: Pointer, grab: Grab): void => {
  const x11 = loadX11FFI();
  for (const lockBits of GRAB_VARIANTS) {
    x11.symbols.XUngrabKey(dpy, grab.keycode, grab.modifiers | lockBits, rootWindow);
  }
};

const register = (accelerator: string, callback: () => void): boolean => {
  const dpy = ensureDisplay();
  if (dpy === null && !waylandWarned && isWaylandSession(process.env)) {
    waylandWarned = true;
    log.warn('register() returns false on Wayland: the GlobalShortcuts portal is not bound yet');
  }
  const grab = dpy === null ? undefined : resolveGrab(accelerator, dpy);
  if (dpy === null || grab === undefined || findRegistration(grab) !== -1) {
    return false;
  }
  const x11 = loadX11FFI();
  grabFailed = false;
  // owner_events FALSE(0), pointer_mode/keyboard_mode GrabModeAsync(1).
  for (const lockBits of GRAB_VARIANTS) {
    x11.symbols.XGrabKey(dpy, grab.keycode, grab.modifiers | lockBits, rootWindow, 0, 1, 1);
  }
  x11.symbols.XSync(dpy, 0);
  if (grabFailed) {
    ungrab(dpy, grab);
    x11.symbols.XSync(dpy, 0);
    return false;
  }
  registrations.push({ ...grab, callback });
  return true;
};

const unregister = (accelerator: string): void => {
  const dpy = display;
  const grab = dpy === null || dpy === undefined ? undefined : resolveGrab(accelerator, dpy);
  if (dpy === null || dpy === undefined || grab === undefined) {
    return;
  }
  const index = findRegistration(grab);
  if (index === -1) {
    return;
  }
  registrations.splice(index, 1);
  ungrab(dpy, grab);
  loadX11FFI().symbols.XFlush(dpy);
};

const unregisterAll = (): void => {
  const dpy = display;
  if (dpy !== null && dpy !== undefined) {
    for (const reg of registrations) {
      ungrab(dpy, reg);
    }
    loadX11FFI().symbols.XFlush(dpy);
  }
  registrations.length = 0;
};

/** Dispatch pending grab `KeyPress` events; called from the gtk-run-loop drain. */
export const pollX11ShortcutsOnce = (): void => {
  const dpy = display;
  if (dpy === null || dpy === undefined) {
    return;
  }
  const x11 = loadX11FFI();
  let budget = 64;
  while (budget > 0 && x11.symbols.XPending(dpy) > 0) {
    budget -= 1;
    x11.symbols.XNextEvent(dpy, ptr(eventBuffer));
    if (eventView.getInt32(XEVENT_TYPE_OFFSET, true) !== KEY_PRESS) {
      continue;
    }
    const keycode = eventView.getUint32(XKEY_KEYCODE_OFFSET, true);
    const state = eventView.getUint32(XKEY_STATE_OFFSET, true);
    for (const reg of registrations) {
      if (reg.keycode === keycode && x11StateMatches(state, reg.modifiers)) {
        reg.callback();
      }
    }
  }
};

const isSupported = (): boolean => ensureDisplay() !== null;

export const linuxGlobalShortcutBackend: GlobalShortcutBackend = {
  isSupported,
  register,
  unregister,
  unregisterAll,
};
