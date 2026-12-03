import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../../../src/common/platform';
import { linuxNotificationBackend } from '../../../../../src/main/platform/linux/gtk-notification';

const isLinux = currentPlatform() === 'linux';

describe('linuxNotificationBackend off Linux', () => {
  test.skipIf(isLinux)('isSupported() returns false instead of throwing', () => {
    expect(linuxNotificationBackend.isSupported()).toBe(false);
  });

  test.skipIf(isLinux)('present() hands back an inert handle when libnotify cannot load', () => {
    const handle = linuxNotificationBackend.present({
      title: 't',
      body: '',
      subtitle: '',
      silent: false,
    });
    expect(() => {
      handle.onClosed(() => undefined);
      handle.close();
    }).not.toThrow();
  });
});
