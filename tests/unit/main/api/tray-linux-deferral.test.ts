import { afterEach, describe, expect, test } from 'bun:test';
import { setTrayBackendForTesting, Tray } from '../../../../src/main/api/tray';

// With BUNMASKA_ENABLE_LINUX_TRAY=0 the real Linux backend hands back its inert tray before any
// FFI, so overriding `process.platform` drives the Linux dispatch safely on any host.

const original = Object.getOwnPropertyDescriptor(process, 'platform');

const setPlatform = (value: string): void => {
  Object.defineProperty(process, 'platform', { value, configurable: true });
};

afterEach(() => {
  setTrayBackendForTesting(undefined);
  delete process.env['BUNMASKA_ENABLE_LINUX_TRAY'];
  if (original) {
    Object.defineProperty(process, 'platform', original);
  }
});

describe('Tray on Linux with the tray switched off', () => {
  test('constructing a Tray does NOT throw', () => {
    setPlatform('linux');
    process.env['BUNMASKA_ENABLE_LINUX_TRAY'] = '0';
    expect(() => new Tray('/tmp/icon.png')).not.toThrow();
  });

  test('every method is a safe no-op and destroy is idempotent', () => {
    setPlatform('linux');
    process.env['BUNMASKA_ENABLE_LINUX_TRAY'] = '0';
    const tray = new Tray('/tmp/icon.png');
    expect(() => {
      tray.setToolTip('hi');
      tray.setTitle('t');
      tray.setImage('/tmp/other.png');
      tray.setContextMenu(null);
    }).not.toThrow();
    expect(tray.isDestroyed()).toBe(false);
    tray.destroy();
    expect(tray.isDestroyed()).toBe(true);
    expect(() => tray.destroy()).not.toThrow();
  });
});
