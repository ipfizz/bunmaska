import { JSCallback } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { reportingThrows } from '../../../common/report-error';
import type { NotificationBackend, NotificationHandle, NotificationSpec } from '../services';
import { cstr } from '../cstr';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';
import { connectSignal, deferCallbackClose } from './gtk-signals';
import { loadLibnotifyFFI } from './libnotify-ffi';

/** `NotifyNotification::closed`: `(notification, user_data) -> void`. */
const CLOSED_CB_DEF = { args: ['ptr', 'ptr'], returns: 'void' } as const;
/** `NotifyActionCallback`: `(notification, action, user_data) -> void`. */
const ACTION_CB_DEF = { args: ['ptr', 'ptr', 'ptr'], returns: 'void' } as const;

/** Keeps each `closed` and action thunk reachable until `closed` fires, then closes both a tick later. */
const liveCallbacks = new Set<JSCallback>();

let initialized = false;

const ensureInit = (): boolean => {
  const notify = loadLibnotifyFFI();
  if (initialized || notify.symbols.notify_is_initted() !== 0) {
    initialized = true;
    return true;
  }
  const ok = notify.symbols.notify_init(cstr('Bunmaska')) !== 0;
  initialized = ok;
  return ok;
};

const isSupported = (): boolean => {
  try {
    return ensureInit();
  } catch {
    return false;
  }
};

/** What `show()` gets without libnotify or a daemon, as Electron's quiet no-op. */
const INERT_HANDLE: NotificationHandle = { close: () => undefined, onClosed: () => undefined };

// ponytail: show/close are libnotify's 25 s sync D-Bus calls; bound them via linux-dbus callMethodSync (5 s).
const present = (spec: NotificationSpec): NotificationHandle => {
  if (!isSupported()) {
    return INERT_HANDLE;
  }
  const notify = loadLibnotifyFFI();
  const gobject = loadGObjectFFI().symbols;

  const notification = notify.symbols.notify_notification_new(
    cstr(spec.title),
    cstr(spec.body),
    null,
  );
  if (notification === null) {
    throw new FFIError('notify_notification_new() returned null');
  }
  if (spec.appName !== undefined) {
    notify.symbols.notify_notification_set_app_name(notification, cstr(spec.appName));
  }
  if (spec.silent) {
    // set_hint sinks the floating GVariant.
    notify.symbols.notify_notification_set_hint(
      notification,
      cstr('suppress-sound'),
      loadGlibFFI().symbols.g_variant_new_boolean(1),
    );
  }

  let onClosed: (() => void) | undefined;
  let onClick: (() => void) | undefined;
  let open = true;
  const actionCallback = new JSCallback(
    reportingThrows(() => onClick?.()),
    ACTION_CB_DEF,
  );
  liveCallbacks.add(actionCallback);
  notify.symbols.notify_notification_add_action(
    notification,
    cstr('default'),
    cstr('Open'),
    actionCallback.ptr,
    null,
    null,
  );

  // No daemon (headless CI) makes show return FALSE and `closed` never fires, so release now.
  if (notify.symbols.notify_notification_show(notification, null) === 0) {
    liveCallbacks.delete(actionCallback);
    deferCallbackClose([actionCallback]);
    gobject.g_object_unref(notification);
    return INERT_HANDLE;
  }

  const callback = new JSCallback(
    reportingThrows(() => {
      open = false;
      liveCallbacks.delete(callback);
      liveCallbacks.delete(actionCallback);
      gobject.g_signal_handler_disconnect(notification, connection.handlerId);
      deferCallbackClose([
        callback,
        actionCallback,
        { close: () => gobject.g_object_unref(notification) },
      ]);
      onClosed?.();
    }),
    CLOSED_CB_DEF,
  );
  liveCallbacks.add(callback);
  const connection = connectSignal(notification, 'closed', callback);

  return {
    close: () => {
      if (open) {
        notify.symbols.notify_notification_close(notification, null);
      }
    },
    onClosed: (cb) => {
      onClosed = cb;
    },
    onClick: (cb) => {
      onClick = cb;
    },
  };
};

/** The libnotify notification backend. */
export const linuxNotificationBackend: NotificationBackend = {
  isSupported,
  present,
};
