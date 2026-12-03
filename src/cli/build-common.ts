/** Steps every `bunmaska build` target shares. */

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { classifyPin } from '../common/engine-id';
import type { Arch, Platform } from '../common/platform';
import {
  bundlePreloadAssets,
  copyAppAssets,
  sourceDirDefine,
  writeAppManifest,
} from './app-assets';
import { runTool } from './run-tool';

/**
 * Info.plist and a Windows VERSIONINFO accept only numeric `major.minor.patch`:
 * `0.1.0-alpha.2+b5` -> `0.1.0`, `1.2` -> `1.2.0`, a non-numeric segment -> `0`.
 */
export const numericVersion = (version: string): string => {
  const core = (version.split('+', 1)[0] ?? '').split('-', 1)[0] ?? '';
  const parts = core
    .split('.')
    .slice(0, 3)
    .map((segment) => {
      const value = Number.parseInt(segment, 10);
      return Number.isNaN(value) ? '0' : String(value);
    });
  while (parts.length < 3) {
    parts.push('0');
  }
  return parts.join('.');
};

/** A full engine id built for `target` verbatim, else `system`; the caller warns about a downgrade. */
export const resolveBuildEngineId = (
  webkitPin: string | undefined,
  target: { readonly os: Platform; readonly arch: Arch },
): string =>
  // ponytail: a bare version (`2.52.4`) is `malformed` here; resolve it via the catalog
  webkitPin !== undefined && classifyPin(webkitPin, target).kind === 'usable'
    ? webkitPin
    : 'system';

/** Each target builds into its own `<out>/<os>-<arch>`, so targets never mix files or feeds. */
export const targetOutDir = (out: string, os: Platform, arch: Arch): string =>
  join(out, `${os}-${arch}`);

/** Empty `dir` for a new build; only an earlier build, which holds `marker`, is ever deleted. */
export const replaceBuildDir = (dir: string, marker: string): void => {
  if (existsSync(dir) && readdirSync(dir).length > 0 && !existsSync(marker)) {
    throw new Error(
      `bunmaska build: refusing to replace ${dir}: it is not an earlier build (no ${marker}).`,
    );
  }
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
};

/**
 * The `bun build --compile` argv after the Bun binary; `extra` (target, minify) follows `--compile`.
 * Bun's own default lets a built app load `.env` and `bunfig.toml` from whatever folder it starts
 * in (a Linux desktop launch starts in `$HOME`); Electron apps read neither.
 */
export const compileArgs = (
  entry: string,
  outfile: string,
  extra: readonly string[] = [],
): string[] => [
  'build',
  entry,
  '--compile',
  ...extra,
  '--no-compile-autoload-dotenv',
  '--no-compile-autoload-bunfig',
  ...sourceDirDefine(entry),
  '--outfile',
  outfile,
];

/** Compiles with the running Bun, never whichever `bun` is first on PATH. */
export const compileApp = (
  entry: string,
  outfile: string,
  extra: readonly string[] = [],
): Promise<void> =>
  runTool('bun build --compile', [process.execPath, ...compileArgs(entry, outfile, extra)]);

export type AppPayload = {
  readonly entry: string;
  readonly name: string;
  readonly version: string;
  readonly channel?: string;
  /** `bunmaska.config` preloads to pre-bundle beyond the ones whose path names a preload. */
  readonly preloads?: readonly string[];
  /** A built renderer directory, shipped as `renderer/`. */
  readonly rendererDir?: string;
};

/** Everything the app reads at runtime besides the executable, written into `destination`. */
export const stageAppPayload = (destination: string, payload: AppPayload): void => {
  copyAppAssets(payload.entry, destination);
  bundlePreloadAssets(payload.entry, destination, payload.preloads);
  writeAppManifest(destination, payload.entry, payload.name, payload.version, payload.channel);
  if (payload.rendererDir !== undefined) {
    cpSync(payload.rendererDir, join(destination, 'renderer'), { recursive: true });
  }
};
