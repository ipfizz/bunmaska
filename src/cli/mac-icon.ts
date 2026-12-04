import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTool } from './run-tool';

/** One entry of a macOS `.iconset`: the file name and the square pixel size. */
export type IconsetEntry = {
  readonly name: string;
  readonly size: number;
};

/** The ten `.iconset` members macOS requires; each `@2x` is double its sibling. */
export const iconsetSpec = (): readonly IconsetEntry[] => [
  { name: 'icon_16x16.png', size: 16 },
  { name: 'icon_16x16@2x.png', size: 32 },
  { name: 'icon_32x32.png', size: 32 },
  { name: 'icon_32x32@2x.png', size: 64 },
  { name: 'icon_128x128.png', size: 128 },
  { name: 'icon_128x128@2x.png', size: 256 },
  { name: 'icon_256x256.png', size: 256 },
  { name: 'icon_256x256@2x.png', size: 512 },
  { name: 'icon_512x512.png', size: 512 },
  { name: 'icon_512x512@2x.png', size: 1024 },
];

export const buildSipsArgs = (size: number, src: string, dest: string): string[] => [
  '-z',
  String(size),
  String(size),
  src,
  '--out',
  dest,
];

export const buildIconutilArgs = (iconsetDir: string, outIcns: string): string[] => [
  '-c',
  'icns',
  iconsetDir,
  '-o',
  outIcns,
];

export const convertPngToIcns = async (pngPath: string, outIcns: string): Promise<void> => {
  const work = mkdtempSync(join(tmpdir(), 'bunmaska-iconset-'));
  // iconutil only accepts a directory whose name ends in `.iconset`.
  const iconsetDir = join(work, 'icon.iconset');
  mkdirSync(iconsetDir, { recursive: true });
  try {
    for (const { name, size } of iconsetSpec()) {
      await runTool('sips', ['sips', ...buildSipsArgs(size, pngPath, join(iconsetDir, name))]);
    }
    await runTool('iconutil', ['iconutil', ...buildIconutilArgs(iconsetDir, outIcns)]);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

export type ConvertIcon = (pngPath: string, outIcns: string) => Promise<void>;
