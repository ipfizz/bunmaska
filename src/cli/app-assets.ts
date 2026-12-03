import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { InvalidArgumentError } from '../common/errors';
import { BUILT_FOR_KEY, type BuiltFor, DEFAULT_CHANNEL } from '../common/manifest';
import { createLogger } from '../common/logger';
import type { Platform } from '../common/platform';
import { buildPreloadBundler, type PreloadBundler } from '../common/preload-bundle';
import { findManifest } from '../main/api/app-metadata';

const log = createLogger('build');

// An allowlist, not a denylist: the entry's directory can hold the update-signing key.
const RUNTIME_ASSET_EXTENSIONS = new Set(
  (
    '.html .htm .js .mjs .cjs .css .json .wasm .txt ' +
    '.png .jpg .jpeg .gif .svg .webp .avif .ico .icns .bmp .woff .woff2 .ttf .otf ' +
    '.mp3 .mp4 .m4a .aac .wav .ogg .webm .flac .dylib .so .dll'
  ).split(' '),
);

const NATIVE_LIBRARY: Readonly<Record<Platform, string>> = {
  macos: '.dylib',
  linux: '.so',
  windows: '.dll',
};

// Compiled into the executable, or a file the build writes itself: never worth listing.
const SOURCE_FILE = /\.(?:[cm]?tsx?|jsx|map)$|^(?:package\.json|bunmaska\.config\.[cm]?[jt]s)$/i;

// A data file named like a key (Google's credentials.json and token.json, a GCP or Firebase
// service-account key, an OAuth client_secret_*.json) ships only when the config lists it.
const CREDENTIAL_NAME =
  /^(?:.*(?:credential|secret|service[-_.]?account|adminsdk|private[-_.]?key|api[-_.]?key|passw(?:or)?d).*|tokens?)\.(?:json|txt)$/i;

/** Whether a file of this name ships beside the executable. */
export const isRuntimeAsset = (name: string): boolean =>
  RUNTIME_ASSET_EXTENSIONS.has(extname(name).toLowerCase());

export type AssetRules = {
  /** The target OS: only its native libraries ship (all three when absent). */
  readonly target?: Platform;
  /** Folders builds write into (any target's output), never shipped. */
  readonly outputs?: readonly string[];
  /** The project root `include` and `exclude` globs are relative to (default: the cwd). */
  readonly root?: string;
  /** Globs of files that ship whatever their type or name. */
  readonly include?: readonly string[];
  /** Globs of files that never ship. */
  readonly exclude?: readonly string[];
};

/** What {@link copyAppAssets} did, as `/`-separated paths relative to the entry's folder. */
export type AssetReport = {
  readonly copied: readonly string[];
  /** Not a known asset type, and not source code. */
  readonly leftOut: readonly string[];
  /** Named like credentials. */
  readonly withheld: readonly string[];
};

const shipsByType = (name: string, target: Platform | undefined): boolean => {
  const ext = extname(name).toLowerCase();
  const isLibrary = Object.values(NATIVE_LIBRARY).includes(ext);
  return (
    isRuntimeAsset(name) && (!isLibrary || target === undefined || NATIVE_LIBRARY[target] === ext)
  );
};

/**
 * Copy what the app reads at runtime from the entry's folder (recursively) into `destination`.
 * Never: dot entries, node_modules, `.app` bundles, build outputs (and `destination`), the entry.
 */
export const copyAppAssets = (
  entry: string,
  destination: string,
  rules: AssetRules = {},
): AssetReport => {
  const report = { copied: [] as string[], leftOut: [] as string[], withheld: [] as string[] };
  const source = dirname(resolve(entry));
  if (!existsSync(source)) {
    return report;
  }
  const skipped = new Set([
    resolve(destination),
    ...(rules.outputs ?? []).map((dir) => resolve(dir)),
  ]);
  const root = resolve(rules.root ?? process.cwd());
  const globs = (patterns: readonly string[] = []) =>
    patterns.map((pattern) => new Bun.Glob(pattern));
  const include = globs(rules.include);
  const exclude = globs(rules.exclude);
  const walk = (dir: string, prefix: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const from = join(dir, item.name);
      const path = `${prefix}${item.name}`;
      if (item.name.startsWith('.') || item.name === 'node_modules' || skipped.has(from)) {
        continue;
      }
      if (item.isDirectory()) {
        if (!/\.app$/i.test(item.name)) {
          walk(from, `${path}/`);
        }
        continue;
      }
      const projectPath = relative(root, from).split(sep).join('/');
      if (
        statSync(from, { throwIfNoEntry: false })?.isFile() !== true ||
        from === resolve(entry) ||
        exclude.some((g) => g.match(projectPath))
      ) {
        continue;
      }
      const listed = include.some((g) => g.match(projectPath));
      if (!listed && !shipsByType(item.name, rules.target)) {
        // Another OS's native library stays out by design; an unknown type may be one the app reads.
        if (!isRuntimeAsset(item.name) && !SOURCE_FILE.test(item.name)) {
          report.leftOut.push(path);
        }
      } else if (!listed && CREDENTIAL_NAME.test(item.name)) {
        report.withheld.push(path);
      } else {
        mkdirSync(join(destination, prefix), { recursive: true });
        copyFileSync(from, join(destination, path));
        report.copied.push(path);
      }
    }
  };
  walk(source, '');
  return report;
};

/**
 * The compile flag naming the entry's folder for the runtime: Bun inlines `__dirname` as that
 * real build-machine path, and a packaged app maps it onto the copy beside the executable.
 */
export const sourceDirDefine = (entry: string): string[] => [
  '--define',
  `BUNMASKA_SOURCE_DIR:${JSON.stringify(realpathSync(dirname(resolve(entry))))}`,
];

const readIfPresent = (path: string): string | undefined =>
  existsSync(path) ? readFileSync(path, 'utf8') : undefined;

/**
 * The runtime reads a compiled app's name and version only from `package.json` beside it. The
 * name is the one dev reads from the entry's project (so `userData` stays put), else `name`.
 * It also records the bundle name and channel that autoUpdater binds a signed feed to.
 */
export const writeAppManifest = (
  destination: string,
  entry: string,
  name: string,
  version: string,
  channel: string = DEFAULT_CHANNEL,
): void => {
  const project = findManifest(dirname(resolve(entry)), readIfPresent)?.manifest;
  const named = project?.productName !== undefined || project?.name !== undefined;
  const manifest = named
    ? { name: project?.name, productName: project?.productName, version }
    : { productName: name, version };
  const builtFor: BuiltFor = { name, channel };
  writeFileSync(
    join(destination, 'package.json'),
    `${JSON.stringify({ ...manifest, [BUILT_FOR_KEY]: builtFor })}\n`,
  );
};

/** A script whose path names a preload (`preload.js`, `src/preload/index.ts`), never a test or `.d.ts`. */
export const isPreloadScript = (relativePath: string): boolean =>
  /preload/i.test(relativePath) &&
  /\.[cm]?[jt]s$/i.test(relativePath) &&
  !/\.(?:test|spec|d)\.[cm]?[jt]s$/i.test(relativePath);

const findPreloads = (dir: string, root: string, skip: string): string[] => {
  const found: string[] = [];
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.name.startsWith('.') || item.name === 'node_modules' || path === skip) {
      continue;
    }
    if (item.isDirectory()) {
      found.push(...findPreloads(path, root, skip));
    } else if (item.isFile() && isPreloadScript(relative(root, path))) {
      found.push(relative(root, path));
    }
  }
  return found;
};

/**
 * Bundle every preload beside or below the entry (a script whose path names a preload, plus
 * `configured` absolute paths) to the same relative path in `destination`, where a packaged app
 * injects it as-is: there `electron` cannot resolve at runtime (D046). Returns the paths bundled.
 */
export const bundlePreloadAssets = (
  entry: string,
  destination: string,
  configured: readonly string[] = [],
  bundler: PreloadBundler = buildPreloadBundler,
): string[] => {
  const root = dirname(resolve(entry));
  const named = existsSync(root) ? findPreloads(root, root, resolve(destination)) : [];
  const listed = configured.map((path) => {
    const relativePath = relative(root, resolve(path));
    if (relativePath === '..' || relativePath.startsWith(`..${sep}`) || isAbsolute(relativePath)) {
      throw new InvalidArgumentError(
        `bunmaska.config preload ${path} must sit beside or below the entry file (${root})`,
      );
    }
    return relativePath;
  });
  const bundled: string[] = [];
  for (const relativePath of new Set([...listed, ...named])) {
    let code: string;
    try {
      code = bundler.bundle(join(root, relativePath));
    } catch (error) {
      if (listed.includes(relativePath)) {
        throw error;
      }
      // A name match may be a helper, not a preload; a real one fails again, loudly, at runtime.
      log.warn(`not pre-bundling ${relativePath}`, error);
      continue;
    }
    const target = join(destination, relativePath);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, code);
    bundled.push(relativePath);
  }
  return bundled;
};
