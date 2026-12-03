import {
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { InvalidArgumentError } from '../common/errors';
import { BUILT_FOR_KEY, type BuiltFor, DEFAULT_CHANNEL } from '../common/manifest';
import { createLogger } from '../common/logger';
import { defaultPreloadBundler, type PreloadBundler } from '../common/preload-bundle';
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

/** Whether a file of this name ships beside the executable. */
export const isRuntimeAsset = (name: string): boolean =>
  RUNTIME_ASSET_EXTENSIONS.has(extname(name).toLowerCase());

const shipsAsAsset = (path: string): boolean => {
  const name = basename(path);
  if (name.startsWith('.') || name === 'node_modules') {
    return false;
  }
  return statSync(path).isDirectory() || isRuntimeAsset(name);
};

/**
 * Copy the entry's allowlisted sibling assets (recursively) beside the executable.
 * The build output is skipped, so a destination under the entry dir never copies into itself.
 */
export const copyAppAssets = (entry: string, destination: string): string[] => {
  const source = dirname(entry);
  if (!existsSync(source)) {
    return [];
  }
  const resolvedDestination = resolve(destination);
  const copied: string[] = [];
  for (const name of readdirSync(source)) {
    const from = resolve(source, name);
    if (resolvedDestination === from || resolvedDestination.startsWith(`${from}${sep}`)) {
      continue;
    }
    if (!shipsAsAsset(from)) {
      continue;
    }
    cpSync(from, join(destination, name), { recursive: true, filter: shipsAsAsset });
    copied.push(name);
  }
  return copied;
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

// A script whose path names a preload (`preload.js`, `src/preload/index.ts`), never a test or `.d.ts`.
const isPreloadScript = (relativePath: string): boolean =>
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
  bundler: PreloadBundler = defaultPreloadBundler,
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
