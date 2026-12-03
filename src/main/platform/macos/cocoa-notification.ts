import type { NotificationBackend, NotificationHandle, NotificationSpec } from '../services';
import { nsString, nsStringToString } from './cocoa-foundation';
import { msgSendI64, msgSendPtr, msgSendReturnsI64 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { defineObjcClass } from './cocoa-runtime-class';
import type { Handle } from './objc';

// ponytail: deprecated NSUserNotification. Un-bundled, UNUserNotificationCenter raises (an abort under
// FFI) where this center is just nil, so nothing is delivered; switch once apps always ship bundled.

let centerForTesting: Handle | undefined;

/** A stand-in for the default center; `undefined` restores it. @internal */
export const setNotificationCenterForTesting = (center: Handle | undefined): void => {
  centerForTesting = center;
};

const defaultCenter = (): Handle => {
  if (centerForTesting !== undefined) {
    return centerForTesting;
  }
  const rt = cocoa();
  return rt.msgSend(
    rt.classes.get('NSUserNotificationCenter'),
    rt.selectors.get('defaultUserNotificationCenter'),
  );
};

type Shown = { readonly notification: Handle; onClick?: () => void; delivered: boolean };

/** Ours (+1) by identifier, until clicked, closed, or no longer listed in Notification Center. */
const shown = new Map<string, Shown>();

const forget = (id: string): void => {
  const entry = shown.get(id);
  if (entry !== undefined) {
    shown.delete(id);
    cocoa().msgSend(entry.notification, cocoa().selectors.get('release'));
  }
};

const identifierOf = (notification: Handle): string =>
  nsStringToString(cocoa().msgSend(notification, cocoa().selectors.get('identifier')));

/** The center reports no dismissal, so a delivered notification it no longer lists was dismissed. */
const forgetDismissed = (center: Handle): void => {
  const rt = cocoa();
  const list = rt.msgSend(center, rt.selectors.get('deliveredNotifications'));
  const count = Number(msgSendReturnsI64(list, rt.selectors.get('count')));
  const listed = new Set<string>();
  for (let i = 0; i < count; i += 1) {
    listed.add(identifierOf(msgSendI64(list, rt.selectors.get('objectAtIndex:'), BigInt(i))));
  }
  for (const [id, entry] of shown) {
    if (entry.delivered && !listed.has(id)) {
      forget(id);
    }
  }
};

let delegate: Handle | undefined;

/** The center holds its delegate weakly, so this one lives for the process. */
export const notificationDelegate = (): Handle => {
  if (delegate !== undefined) {
    return delegate;
  }
  const rt = cocoa();
  const cls = defineObjcClass('BunmaskaNotificationDelegate', 'NSObject', [
    {
      // Without a YES here AppKit skips the banner while the app is frontmost.
      selector: 'userNotificationCenter:shouldPresentNotification:',
      typeEncoding: 'c@:@@',
      args: ['object', 'object'],
      returns: 'bool',
      impl: () => 1,
    },
    {
      selector: 'userNotificationCenter:didDeliverNotification:',
      typeEncoding: 'v@:@@',
      args: ['object', 'object'],
      impl: (_self, _cmd, _center, notification) => {
        const entry = shown.get(identifierOf(notification));
        if (entry !== undefined) {
          entry.delivered = true;
        }
      },
    },
    {
      selector: 'userNotificationCenter:didActivateNotification:',
      typeEncoding: 'v@:@@',
      args: ['object', 'object'],
      impl: (_self, _cmd, _center, notification) => {
        const id = identifierOf(notification);
        const onClick = shown.get(id)?.onClick;
        forget(id);
        onClick?.();
      },
    },
  ]);
  delegate = rt.msgSend(rt.msgSend(cls, rt.selectors.get('alloc')), rt.selectors.get('init'));
  return delegate;
};

const buildNotification = (spec: NotificationSpec, id: string): Handle => {
  const rt = cocoa();
  const notification = rt.msgSend(
    rt.msgSend(rt.classes.get('NSUserNotification'), rt.selectors.get('alloc')),
    rt.selectors.get('init'),
  );
  // Unique across launches: Notification Center keeps the last run's banners, and a reused id replaces one.
  msgSendPtr(notification, rt.selectors.get('setIdentifier:'), nsString(id));
  msgSendPtr(notification, rt.selectors.get('setTitle:'), nsString(spec.title));
  msgSendPtr(notification, rt.selectors.get('setInformativeText:'), nsString(spec.body));
  if (spec.subtitle.length > 0) {
    msgSendPtr(notification, rt.selectors.get('setSubtitle:'), nsString(spec.subtitle));
  }
  // NSUserNotification is silent unless soundName is set.
  if (!spec.silent) {
    msgSendPtr(
      notification,
      rt.selectors.get('setSoundName:'),
      nsString('NSUserNotificationDefaultSoundName'),
    );
  }
  return notification;
};

const present = (spec: NotificationSpec): NotificationHandle => {
  const rt = cocoa();
  const id = `bunmaska-${crypto.randomUUID()}`;
  const center = defaultCenter();
  let entry: Shown | undefined;
  if (center !== 0n) {
    forgetDismissed(center);
    entry = { notification: buildNotification(spec, id), delivered: false };
    shown.set(id, entry);
    msgSendPtr(center, rt.selectors.get('setDelegate:'), notificationDelegate());
    msgSendPtr(center, rt.selectors.get('deliverNotification:'), entry.notification);
  }
  return {
    close: () => {
      const notification = shown.get(id)?.notification;
      const c = defaultCenter();
      if (notification !== undefined && c !== 0n) {
        msgSendPtr(c, rt.selectors.get('removeDeliveredNotification:'), notification);
      }
      forget(id);
    },
    onClosed: () => undefined, // ponytail: NSUserNotificationCenter's delegate reports no dismissal.
    onClick: (cb) => {
      if (entry !== undefined) {
        entry.onClick = cb;
      }
    },
  };
};

/** True only in a bundled app, where the default center is non-nil. */
const isSupported = (): boolean => {
  try {
    return defaultCenter() !== 0n;
  } catch {
    return false;
  }
};

export const macosNotificationBackend: NotificationBackend = {
  isSupported,
  present,
};
