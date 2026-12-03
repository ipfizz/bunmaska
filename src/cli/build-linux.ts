import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { classifyPin } from '../common/engine-id';
import { slugifyName } from '../common/manifest';
import { type Arch, currentArch, type Platform } from '../common/platform';
import { BUNMASKA_VERSION } from '../common/version';
import {
  bundlePreloadAssets,
  copyAppAssets,
  sourceDirDefine,
  writeAppManifest,
} from './app-assets';
import { runTool } from './run-tool';
import { packageDeb, tarGz } from './deb';

export type LinuxLayout = {
  readonly appDir: string;
  readonly slug: string;
  /** `usr/lib/<slug>/<slug>`: the binary and its assets share a directory no other package owns. */
  readonly binPath: string;
  /** `usr/bin/<slug>`, a relative link to {@link binPath}; the only file in the shared `usr/bin`. */
  readonly launcherPath: string;
  readonly desktopPath: string;
  readonly iconPath: string;
  readonly engineIdPath: string;
};

/** Paths of the `<out>/<Name>` AppDir tree; POSIX joins so any build host lays it out alike. */
export const linuxLayout = (out: string, name: string): LinuxLayout => {
  const { join } = posix;
  const slug = slugifyName(name);
  const appDir = join(out, name);
  return {
    appDir,
    slug,
    binPath: join(appDir, 'usr', 'lib', slug, slug),
    launcherPath: join(appDir, 'usr', 'bin', slug),
    desktopPath: join(appDir, 'usr', 'share', 'applications', `${slug}.desktop`),
    iconPath: join(appDir, 'usr', 'share', 'icons', 'hicolor', '512x512', 'apps', `${slug}.png`),
    engineIdPath: join(appDir, 'usr', 'lib', slug, 'engine.id'),
  };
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

export const tarballName = (name: string, arch: Arch = currentArch()): string =>
  `${name}-linux-${arch}.tar.gz`;

export type DesktopEntryOptions = {
  readonly name: string;
  readonly slug: string;
  readonly comment: string;
};

export const buildDesktopEntry = (opts: DesktopEntryOptions): string =>
  [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${opts.name}`,
    `Exec=${opts.slug}`,
    `Icon=${opts.slug}`,
    'Categories=Utility;',
    'Terminal=false',
    `Comment=${opts.comment}`,
    '',
  ].join('\n');

const compileLinuxBinary = async (entry: string, outfile: string, arch: Arch): Promise<void> => {
  await runTool('bun build --compile', [
    process.execPath,
    'build',
    entry,
    '--compile',
    `--target=bun-linux-${arch}`,
    ...sourceDirDefine(entry),
    '--outfile',
    outfile,
  ]);
};

export type BuildLinuxAppOptions = {
  /** A built renderer directory to ship as `renderer/` beside the executable. */
  readonly rendererDir?: string;
  /** `bunmaska.config` preloads to pre-bundle beyond the ones whose path names a preload. */
  readonly preloads?: readonly string[];
  readonly entry: string;
  readonly name: string;
  readonly id?: string;
  readonly out?: string;
  readonly icon?: string;
  /** Engine-id to bake (the per-app pin); `system` (the default) = OS WebView. */
  readonly engineId?: string;
  /** The app's own version for the .deb; defaults to the framework version. */
  readonly version?: string;
  /** The update channel the app is built for (default `stable`); autoUpdater holds feeds to it. */
  readonly channel?: string;
  /** The .deb `Maintainer`, `Name <email>`; defaults to one derived from the bundle id. */
  readonly maintainer?: string;
  /** Target architecture; defaults to the host's. */
  readonly arch?: Arch;
};

export type BuildLinuxAppResult = {
  readonly appDir: string;
  readonly tarball: string;
  readonly deb: string;
};

export const buildLinuxApp = async (opts: BuildLinuxAppOptions): Promise<BuildLinuxAppResult> => {
  const out = opts.out ?? process.cwd();
  const layout = linuxLayout(out, opts.name);
  if (layout.slug.length < 2) {
    throw new Error(
      `bunmaska build: a .deb package name needs at least 2 characters (got "${layout.slug}"); use a longer app name.`,
    );
  }
  const maintainer =
    opts.maintainer ?? `${opts.id ?? `com.bunmaska.${layout.slug}`} <noreply@bunmaska.dev>`;
  const description = `${opts.name} built with Bunmaska`;
  const version = opts.version ?? BUNMASKA_VERSION;

  // Start clean (everything the build writes is under usr/): cpSync merges into stale trees.
  rmSync(join(layout.appDir, 'usr'), { recursive: true, force: true });
  mkdirSync(dirname(layout.binPath), { recursive: true });
  mkdirSync(dirname(layout.launcherPath), { recursive: true });
  mkdirSync(dirname(layout.desktopPath), { recursive: true });

  const arch = opts.arch ?? currentArch();
  await compileLinuxBinary(opts.entry, layout.binPath, arch);
  chmodSync(layout.binPath, 0o755);
  symlinkSync(posix.join('..', 'lib', layout.slug, layout.slug), layout.launcherPath);

  const assetsDir = dirname(layout.binPath);
  copyAppAssets(opts.entry, assetsDir);
  bundlePreloadAssets(opts.entry, assetsDir, opts.preloads);
  writeAppManifest(assetsDir, opts.entry, opts.name, version, opts.channel);
  if (opts.rendererDir !== undefined) {
    cpSync(opts.rendererDir, join(assetsDir, 'renderer'), { recursive: true });
  }

  writeFileSync(
    layout.desktopPath,
    buildDesktopEntry({ name: opts.name, slug: layout.slug, comment: description }),
  );

  if (opts.icon !== undefined) {
    if (!existsSync(opts.icon)) {
      throw new Error(`bunmaska build: icon not found: ${opts.icon}`);
    }
    mkdirSync(dirname(layout.iconPath), { recursive: true });
    copyFileSync(opts.icon, layout.iconPath);
  }

  writeFileSync(layout.engineIdPath, `${opts.engineId ?? 'system'}\n`);

  const tarball = join(out, tarballName(opts.name, arch));
  await tarGz(tarball, out, opts.name);

  const deb = await packageDeb({
    layout,
    out,
    version,
    arch,
    name: opts.name,
    maintainer,
    description,
  });

  return { appDir: layout.appDir, tarball, deb };
};
