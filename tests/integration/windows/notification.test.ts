import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { Notification } from '../../../src/main/api/notification';
import { windowsNotificationBackend } from '../../../src/main/platform/windows/windows-notification';

// A refused balloon throws from present(), so each test here also proves Shell_NotifyIconW took it.
const spec = {
  title: 'Bunmaska',
  body: 'Hello from the Windows backend',
  subtitle: '',
  silent: false,
};

describe.skipIf(currentPlatform() !== 'windows')('Windows notification backend', () => {
  test('isSupported is true', () => {
    expect(windowsNotificationBackend.isSupported()).toBe(true);
  });

  test('onClosed registers a callback without firing it eagerly', () => {
    const handle = windowsNotificationBackend.present(spec);
    let closed = 0;
    handle.onClosed(() => {
      closed += 1;
    });
    expect(closed).toBe(0);
    handle.close(); // an explicit close fires onClosed
    expect(closed).toBe(1);
  });
});

describe.skipIf(currentPlatform() !== 'windows')(
  'Windows public Notification (over the real backend)',
  () => {
    test('show emits "show" and close tears it down', () => {
      const notification = new Notification({ title: 'Bunmaska', body: 'beta' });
      let shown = 0;
      notification.on('show', () => {
        shown += 1;
      });
      notification.show();
      expect(shown).toBe(1);
      expect(() => notification.close()).not.toThrow();
    });

    test('Notification.isSupported is true on Windows', () => {
      expect(Notification.isSupported()).toBe(true);
    });
  },
);
