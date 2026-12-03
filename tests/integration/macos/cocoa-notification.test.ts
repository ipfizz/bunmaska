import { afterEach, describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { msgSendPtr, msgSendPtrPtr } from '../../../src/main/platform/macos/cocoa-msgsend-variants';
import {
  macosNotificationBackend,
  notificationDelegate,
  setNotificationCenterForTesting,
} from '../../../src/main/platform/macos/cocoa-notification';
import { cocoa } from '../../../src/main/platform/macos/cocoa-runtime';
import { defineObjcClass } from '../../../src/main/platform/macos/cocoa-runtime-class';
import type { Handle } from '../../../src/main/platform/macos/objc';
import type { NotificationSpec } from '../../../src/main/platform/services';
import { objcWeakRef } from '../../helpers/objc-weak';

const isMac = currentPlatform() === 'macos';

const spec = (title: string): NotificationSpec => ({
  title,
  body: 'body',
  subtitle: '',
  silent: true,
});

/** What the fake center was given, and what it still lists as Notification Center would. */
const fake = { delivered: [] as Handle[], listed: [] as Handle[] };
let fakeCenter: Handle | undefined;

/** A center that retains what it delivers, like the real one, so a bundle is not needed. */
const useFakeCenter = (): Handle => {
  const rt = cocoa();
  const sel = (name: string): Handle => rt.selectors.get(name);
  fakeCenter ??= rt.msgSend(
    rt.msgSend(
      defineObjcClass('BunmaskaTestNotificationCenter', 'NSObject', [
        { selector: 'setDelegate:', typeEncoding: 'v@:@', args: ['object'], impl: () => undefined },
        {
          selector: 'deliverNotification:',
          typeEncoding: 'v@:@',
          args: ['object'],
          impl: (_self, _cmd, notification) => {
            rt.msgSend(notification, sel('retain'));
            fake.delivered.push(notification);
            fake.listed.push(notification);
          },
        },
        {
          selector: 'removeDeliveredNotification:',
          typeEncoding: 'v@:@',
          args: ['object'],
          impl: (_self, _cmd, notification) => {
            fake.listed = fake.listed.filter((listed) => listed !== notification);
          },
        },
        {
          selector: 'deliveredNotifications',
          typeEncoding: '@@:',
          args: [],
          returns: 'object',
          impl: () => {
            const array = rt.msgSend(rt.classes.get('NSMutableArray'), sel('array'));
            for (const notification of fake.listed) {
              msgSendPtr(array, sel('addObject:'), notification);
            }
            return array;
          },
        },
      ]),
      sel('alloc'),
    ),
    sel('init'),
  );
  setNotificationCenterForTesting(fakeCenter);
  return fakeCenter;
};

const tell = (selector: string, notification: Handle): void => {
  msgSendPtrPtr(
    notificationDelegate(),
    cocoa().selectors.get(selector),
    fakeCenter ?? 0n,
    notification,
  );
};

describe.skipIf(!isMac)('cocoa-notification', () => {
  afterEach(() => {
    setNotificationCenterForTesting(undefined);
  });

  // Un-bundled (bun test) the default center is nil, so nothing is delivered.
  test('present() and its handle run without throwing', () => {
    const handle = macosNotificationBackend.present(spec('Bunmaska test'));
    expect(() => handle.onClosed(() => undefined)).not.toThrow();
    expect(() => handle.close()).not.toThrow();
  });

  test('isSupported() is true exactly when the process has a bundle identifier', () => {
    const rt = cocoa();
    const bundle = rt.msgSend(rt.classes.get('NSBundle'), rt.selectors.get('mainBundle'));
    const bundled = rt.msgSend(bundle, rt.selectors.get('bundleIdentifier')) !== 0n;
    expect(macosNotificationBackend.isSupported()).toBe(bundled);
  });

  test('the center delegate asks AppKit to show banners while the app is frontmost', () => {
    const shouldPresent = msgSendPtrPtr(
      notificationDelegate(),
      cocoa().selectors.get('userNotificationCenter:shouldPresentNotification:'),
      0n,
      0n,
    );
    expect(shouldPresent & 0xffn).toBe(1n);
  });

  test('a click reaches only the notification it was delivered for, and only once', () => {
    useFakeCenter();
    const clicks: string[] = [];
    for (const title of ['A', 'B']) {
      macosNotificationBackend.present(spec(title)).onClick?.(() => clicks.push(title));
    }
    const clicked = fake.delivered.at(-2) ?? 0n;
    tell('userNotificationCenter:didActivateNotification:', clicked);
    tell('userNotificationCenter:didActivateNotification:', clicked);
    expect(clicks).toEqual(['A']);
  });

  test('a delivered notification Notification Center stopped listing is dropped at the next show', () => {
    useFakeCenter();
    const clicks: string[] = [];
    macosNotificationBackend.present(spec('Dismissed')).onClick?.(() => clicks.push('dismissed'));
    const dismissed = fake.delivered.at(-1) ?? 0n;
    tell('userNotificationCenter:didDeliverNotification:', dismissed);
    fake.listed = [];
    macosNotificationBackend.present(spec('Next'));
    tell('userNotificationCenter:didActivateNotification:', dismissed);
    expect(clicks).toEqual([]);
  });

  test('close() takes the notification off the center and releases it', () => {
    useFakeCenter();
    const handle = macosNotificationBackend.present(spec('Closed'));
    const notification = fake.delivered.at(-1) ?? 0n;
    const alive = objcWeakRef(notification);
    handle.close();
    expect(fake.listed).not.toContain(notification);
    cocoa().msgSend(notification, cocoa().selectors.get('release')); // the fake center's +1
    expect(alive()).toBe(0n);
  });
});
