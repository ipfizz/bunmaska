/** Steps every `bunmaska build` target shares. */

import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { extname, join, relative } from 'node:path';
import type { BunmaskaConfig } from '../common/config-schema';
import { classifyPin } from '../common/engine-id';
import { slugifyName } from '../common/manifest';
import type { Arch, Platform } from '../common/platform';
import type { BuildOptions } from './parse-args';
import {
  type AssetReport,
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

/**
 * The package and bundle-id name of an app. A name with no Latin letter or digit would slug to
 * `app` for every such app (one .deb replacing another), so it takes the id's last part.
 */
export const appSlug = (name: string, id: string | undefined): string => {
  const fromId = id?.split('.').pop() ?? '';
  if (/[a-z0-9]/i.test(name) || /[a-z0-9]/i.test(fromId)) {
    return slugifyName(/[a-z0-9]/i.test(name) ? name : fromId);
  }
  throw new Error(
    `bunmaska build: "${name}" has no Latin letter or digit to name the package after; ` +
      'set an id (com.example.notes) in bunmaska.config.ts or pass --id.',
  );
};

/** The first line of package.json's `description`: a .deb synopsis and a tooltip are one line. */
export const appDescription = (description: unknown, name: string): string => {
  const line = typeof description === 'string' ? (description.trim().split('\n', 1)[0] ?? '') : '';
  return line.trim().length > 0 ? line.trim() : name;
};

/** The name in package.json's `author`: `Ada <ada@example.com> (https://...)` or `{ name }`. */
export const authorName = (author: unknown): string | undefined => {
  const name =
    typeof author === 'string'
      ? author.replace(/[<(].*$/s, '')
      : typeof author === 'object' && author !== null
        ? (author as Record<string, unknown>)['name']
        : undefined;
  return typeof name === 'string' && name.trim().length > 0 ? name.trim() : undefined;
};

/** The icon types each target ships. */
export const ICON_TYPES: Readonly<Record<Platform, readonly string[]>> = {
  macos: ['.icns', '.png'],
  linux: ['.png'],
  windows: ['.ico'],
};

const ICON_MAGIC: Readonly<Record<string, readonly number[]>> = {
  '.png': [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
  '.icns': [0x69, 0x63, 0x6e, 0x73],
  '.ico': [0x00, 0x00, 0x01, 0x00],
};

/** Run before a build clears or compiles anything, so a bad icon never costs the last good build. */
export const assertIcon = (icon: string, os: Platform): void => {
  if (!existsSync(icon)) {
    throw new Error(`bunmaska build: icon not found: ${icon}`);
  }
  const ext = extname(icon).toLowerCase();
  if (!ICON_TYPES[os].includes(ext)) {
    throw new Error(
      `bunmaska build: a ${os} icon must be ${ICON_TYPES[os].join(' or ')} (got ${icon})`,
    );
  }
  const magic = ICON_MAGIC[ext] ?? [];
  const head = readFileSync(icon).subarray(0, magic.length);
  if (!magic.every((byte, i) => head[i] === byte)) {
    throw new Error(`bunmaska build: ${icon} is not a ${ext.slice(1).toUpperCase()} file`);
  }
};

/** Each target builds into its own `<out>/<os>-<arch>`, so targets never mix files or feeds. */
export const targetOutDir = (out: string, os: Platform, arch: Arch): string =>
  join(out, `${os}-${arch}`);

/** Whether a folder name is one {@link targetOutDir} writes; `bunmaska dev` never watches those. */
export const isTargetOutDir = (name: string): boolean =>
  /^(?:macos|linux|windows)-(?:x64|arm64)$/.test(name);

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
  /** The update channel the app is built for (default `stable`); autoUpdater holds feeds to it. */
  readonly channel?: string;
  /** `bunmaska.config` preloads to pre-bundle beyond the ones whose path names a preload. */
  readonly preloads?: readonly string[];
  /** A built renderer directory, shipped as `renderer/`. */
  readonly rendererDir?: string;
  /** The config's `assets` globs. */
  readonly assets?: BunmaskaConfig['assets'];
};

/** What `bunmaska build` settled before any target-specific step. */
export type BuildRequest = {
  readonly entry: string;
  readonly name: string;
  readonly id: string | undefined;
  readonly icon: string | undefined;
  readonly out: string | undefined;
  readonly version: string;
  readonly channel: string;
  readonly config: BunmaskaConfig;
  readonly configPath: string | undefined;
  readonly options: BuildOptions;
  /** The project's package.json. */
  readonly pkg: Readonly<Record<string, unknown>>;
};

/** What every target ships beside its executable, built after the targets' refusals. */
export type TargetPayload = Pick<AppPayload, 'rendererDir' | 'preloads' | 'assets'>;

/** One target's build: a refusal found before anything is built, or the build of its bundle. */
export type TargetBuild =
  | { readonly problem: string }
  | { readonly run: (payload: TargetPayload) => Promise<string> };

const formatSize = (bytes: number): string =>
  bytes < 1024
    ? `${bytes} B`
    : `${(bytes / 1024 ** (bytes < 1024 ** 2 ? 1 : 2)).toFixed(1)} ${bytes < 1024 ** 2 ? 'KB' : 'MB'}`;

/** Every file a build ships, so nothing reaches users unseen, and what it left out. */
const printPayload = (destination: string, report: AssetReport): void => {
  const files = readdirSync(destination, { recursive: true, withFileTypes: true })
    .filter((item) => !item.isDirectory())
    .map((item) => join(item.parentPath, item.name))
    .map((path) => ({ path: relative(destination, path), size: lstatSync(path).size }))
    .sort((a, b) => a.path.localeCompare(b.path));
  const total = files.reduce((sum, file) => sum + file.size, 0);
  const lines = [
    `bunmaska build: ships ${files.length} files (${formatSize(total)}) in ${destination}:`,
    ...files.map((file) => `  ${file.path}  ${formatSize(file.size)}`),
  ];
  const { leftOut, withheld } = report;
  if (leftOut.length > 0) {
    const more = leftOut.length > 10 ? `, and ${leftOut.length - 10} more` : '';
    lines.push(
      `bunmaska build: left out ${leftOut.slice(0, 10).join(', ')}${more}: not an asset type (list in assets.include to ship).`,
    );
  }
  process.stdout.write(`${lines.join('\n')}\n`);
  if (withheld.length > 0) {
    process.stderr.write(
      `bunmaska build: WARNING: not shipping ${withheld.join(', ')}: named like credentials (list in assets.include to ship anyway).\n`,
    );
  }
};

const ALL_TARGETS = (['macos', 'linux', 'windows'] as const).flatMap((os) =>
  (['x64', 'arm64'] as const).map((arch) => ({ os, arch })),
);

/**
 * Everything the app reads at runtime besides the executable, written into `destination` and
 * printed. `outRoot` is the `--out` every target builds under: no target's output ever ships.
 */
export const stageAppPayload = (
  destination: string,
  payload: AppPayload,
  target: { readonly os: Platform; readonly outRoot: string },
): void => {
  const report = copyAppAssets(payload.entry, destination, {
    ...payload.assets,
    target: target.os,
    outputs: ALL_TARGETS.map(({ os, arch }) => targetOutDir(target.outRoot, os, arch)),
  });
  bundlePreloadAssets(payload.entry, destination, payload.preloads);
  writeAppManifest(destination, payload.entry, payload.name, payload.version, payload.channel);
  if (payload.rendererDir !== undefined) {
    cpSync(payload.rendererDir, join(destination, 'renderer'), { recursive: true });
  }
  printPayload(destination, report);
};
