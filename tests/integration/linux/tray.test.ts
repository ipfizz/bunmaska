import { describe, expect, test } from 'bun:test';
import { ptr } from 'bun:ffi';
import { currentPlatform } from '../../../src/common/platform';
import { cstr } from '../../../src/main/platform/cstr';
import { loadGlibFFI } from '../../../src/main/platform/linux/glib-ffi';
import {
  nodeInfoLookupInterface,
  nodeInfoNewForXml,
} from '../../../src/main/platform/linux/linux-dbus';
import { linuxTrayBackend, SNI_XML } from '../../../src/main/platform/linux/sni-tray';

// Linux-only (xvfb). The live SNI path is gated by BUNMASKA_ENABLE_LINUX_TRAY (CI never sets
// it), so create() is a fast inert no-op here. CI CAN verify the icon pixmap's GVariant and that
// the embedded introspection XML parses + the interface resolves (local, no bus needed).
describe.skipIf(currentPlatform() !== 'linux')('Linux Tray backend (StatusNotifierItem)', () => {
  test("the icon pixmap's ay has one element per byte, copied out of the JS buffer", () => {
    const bytes = new Uint8Array([0xff, 0x10, 0x20, 0x30]);
    const g = loadGlibFFI().symbols;
    const value = g.g_variant_new_fixed_array(g.g_variant_type_new(cstr('y')), ptr(bytes), 4n, 1n);
    bytes.fill(0);
    expect(String(g.g_variant_get_type_string(value))).toBe('ay');
    expect(g.g_variant_n_children(value)).toBe(4n);
    g.g_variant_unref(value);
  });

  test('the embedded SNI introspection XML parses and the interface resolves', () => {
    const node = nodeInfoNewForXml(SNI_XML);
    expect(node).not.toBeNull();
    const iface = nodeInfoLookupInterface(node as never, 'org.kde.StatusNotifierItem');
    expect(iface).not.toBeNull();
  });

  test('create() is a fast inert no-op when the gate is off', () => {
    expect(process.env['BUNMASKA_ENABLE_LINUX_TRAY']).not.toBe('1');
    const start = performance.now();
    const tray = linuxTrayBackend.create('/tmp/nonexistent-icon.png');
    expect(() => {
      tray.setToolTip('hi');
      tray.setImage('/tmp/other.png');
      tray.destroy();
    }).not.toThrow();
    expect(performance.now() - start).toBeLessThan(1000);
    expect(tray.isDestroyed()).toBe(true);
  });
});
