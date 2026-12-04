import { lstatSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTool } from './run-tool';

export type HdiutilOptions = {
  readonly volName: string;
  readonly srcFolder: string;
  readonly outDmg: string;
  readonly sizeMb: number;
};

/** `-ov` overwrites an existing image so repeat builds are idempotent. */
export const buildHdiutilArgs = (opts: HdiutilOptions): string[] => [
  'create',
  '-volname',
  opts.volName,
  '-srcfolder',
  opts.srcFolder,
  '-size',
  `${opts.sizeMb}m`,
  '-ov',
  '-format',
  'UDZO',
  opts.outDmg,
];

/**
 * Room for `bytes` of files plus filesystem overhead. hdiutil's own estimate reads allocated
 * blocks, which APFS may not have committed yet for a file just copied (a 90 MB app failed with
 * "No space left on device"); the image is compressed, so the slack costs nothing.
 */
export const dmgSizeMb = (bytes: number): number => Math.ceil((bytes * 1.25) / 2 ** 20) + 16;

/** Bytes of the regular files under `path`; links count nothing and are not followed. */
const treeBytes = (path: string): number => {
  const stat = lstatSync(path);
  if (stat.isDirectory()) {
    return readdirSync(path).reduce((sum, name) => sum + treeBytes(join(path, name)), 0);
  }
  return stat.isFile() ? stat.size : 0;
};

export type BuildDmgOptions = {
  readonly appDir: string;
  readonly name: string;
  readonly outDmg: string;
};

/** Stages the bundle plus an `/Applications` symlink so the `.dmg` drag-installs. */
export const buildDmg = async (opts: BuildDmgOptions): Promise<void> => {
  const staging = mkdtempSync(join(tmpdir(), 'bunmaska-dmg-'));
  try {
    const stagedApp = join(staging, `${opts.name}.app`);
    await runTool('cp', ['cp', '-R', opts.appDir, stagedApp]);
    await runTool('ln', ['ln', '-s', '/Applications', join(staging, 'Applications')]);
    await runTool('hdiutil', [
      'hdiutil',
      ...buildHdiutilArgs({
        volName: opts.name,
        srcFolder: staging,
        outDmg: opts.outDmg,
        sizeMb: dmgSizeMb(treeBytes(staging)),
      }),
    ]);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

export type BuildDmg = (opts: BuildDmgOptions) => Promise<void>;
