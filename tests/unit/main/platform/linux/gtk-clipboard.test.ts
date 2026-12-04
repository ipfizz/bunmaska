import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../../../src/common/platform';
import {
  formatsFromGdk,
  linuxClipboardBackend,
} from '../../../../../src/main/platform/linux/gtk-clipboard';
import { settled } from '../../../../helpers/settled';

describe('linuxClipboardBackend reads', () => {
  // On Linux the shared test process may hold a real display, where a read would await a pump.
  test.skipIf(currentPlatform() === 'linux')(
    'reject instead of throwing synchronously when GDK is unavailable',
    async () => {
      const reads = [
        linuxClipboardBackend.readText,
        linuxClipboardBackend.readHTML,
        linuxClipboardBackend.readImage,
      ];
      for (const read of reads) {
        let pending: Promise<unknown> = Promise.resolve();
        expect(() => {
          pending = Promise.resolve(read());
        }).not.toThrow();
        expect(await settled(pending)).toThrow();
      }
    },
  );
});

describe('formatsFromGdk', () => {
  test('reports MIME names without parameters, drops GType names and dedupes', () => {
    const gdk = 'gchararray GdkTexture text/plain;charset=utf-8 text/plain image/png';
    expect(formatsFromGdk(gdk)).toEqual(['text/plain', 'image/png']);
  });

  test('returns no formats for an empty clipboard', () => {
    expect(formatsFromGdk('')).toEqual([]);
  });
});
