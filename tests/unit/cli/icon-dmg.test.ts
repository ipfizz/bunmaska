import { describe, expect, test } from 'bun:test';
import { buildHdiutilArgs, dmgSizeMb } from '../../../src/cli/mac-dmg';
import { buildIconutilArgs, buildSipsArgs, iconsetSpec } from '../../../src/cli/mac-icon';

describe('iconsetSpec', () => {
  const spec = iconsetSpec();

  test('lists the ten standard iconset entries', () => {
    expect(spec).toHaveLength(10);
  });

  test('every @2x entry is double its non-retina sibling', () => {
    const bySize = new Map(spec.map((e) => [e.name, e.size]));
    for (const base of ['16x16', '32x32', '128x128', '256x256', '512x512']) {
      const one = bySize.get(`icon_${base}.png`);
      const two = bySize.get(`icon_${base}@2x.png`);
      expect(one).toBeDefined();
      expect(two).toBe((one ?? 0) * 2);
    }
  });
});

describe('buildSipsArgs', () => {
  test('resizes a square to <size>x<size> from src into dest', () => {
    expect(buildSipsArgs(128, '/tmp/src.png', '/tmp/out/icon_128x128.png')).toEqual([
      '-z',
      '128',
      '128',
      '/tmp/src.png',
      '--out',
      '/tmp/out/icon_128x128.png',
    ]);
  });
});

describe('buildIconutilArgs', () => {
  test('converts an iconset directory into an .icns output', () => {
    expect(buildIconutilArgs('/tmp/My App.iconset', '/tmp/out/My App.icns')).toEqual([
      '-c',
      'icns',
      '/tmp/My App.iconset',
      '-o',
      '/tmp/out/My App.icns',
    ]);
  });
});

describe('buildHdiutilArgs', () => {
  const args = buildHdiutilArgs({
    volName: 'My App',
    srcFolder: '/tmp/stage',
    outDmg: '/tmp/out/My App.dmg',
    sizeMb: 123,
  });

  test('builds a compressed UDZO create argv with the volume name, paths and size', () => {
    expect(args).toEqual([
      'create',
      '-volname',
      'My App',
      '-srcfolder',
      '/tmp/stage',
      '-size',
      '123m',
      '-ov',
      '-format',
      'UDZO',
      '/tmp/out/My App.dmg',
    ]);
  });
});

test("dmgSizeMb leaves headroom over the staged bytes, where hdiutil's own estimate fell short", () => {
  const appBytes = 89_160_066; // a Bun 1.4.5 app binary, which failed under hdiutil's estimate
  expect(dmgSizeMb(appBytes) * 2 ** 20).toBeGreaterThan(appBytes * 1.2);
  expect(dmgSizeMb(0)).toBeGreaterThan(0);
});
