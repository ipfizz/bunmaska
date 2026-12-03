import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runTool } from './run-tool';

export type HdiutilOptions = {
  readonly volName: string;
  readonly srcFolder: string;
  readonly outDmg: string;
};

/** `-ov` overwrites an existing image so repeat builds are idempotent. */
export const buildHdiutilArgs = (opts: HdiutilOptions): string[] => [
  'create',
  '-volname',
  opts.volName,
  '-srcfolder',
  opts.srcFolder,
  '-ov',
  '-format',
  'UDZO',
  opts.outDmg,
];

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
      ...buildHdiutilArgs({ volName: opts.name, srcFolder: staging, outDmg: opts.outDmg }),
    ]);
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
};

export type BuildDmg = (opts: BuildDmgOptions) => Promise<void>;
