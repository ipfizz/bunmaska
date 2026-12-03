import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { slugifyName } from '../common/manifest';
import { type Arch, currentArch } from '../common/platform';
import { BUNMASKA_VERSION } from '../common/version';
import {
  type AppPayload,
  assertIcon,
  compileApp,
  replaceBuildDir,
  stageAppPayload,
  targetOutDir,
} from './build-common';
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

/** dpkg installs the archived modes, so a strict build umask would lock out every other user. */
const normalizeModes = (dir: string): void => {
  chmodSync(dir, 0o755);
  for (const item of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, item.name);
    if (item.isDirectory()) {
      normalizeModes(path);
    } else if (item.isFile()) {
      chmodSync(path, (statSync(path).mode & 0o111) === 0 ? 0o644 : 0o755);
    }
  }
};

export type BuildLinuxAppOptions = Omit<AppPayload, 'version'> & {
  readonly id?: string;
  readonly out?: string;
  readonly icon?: string;
  /** Engine-id to bake (the per-app pin); `system` (the default) = OS WebView. */
  readonly engineId?: string;
  /** The app's own version for the .deb; defaults to the framework version. */
  readonly version?: string;
  /** The .deb synopsis and launcher tooltip; defaults to the app name. */
  readonly description?: string;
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
  if (opts.icon !== undefined) {
    assertIcon(opts.icon, 'linux');
  }
  const arch = opts.arch ?? currentArch();
  const outRoot = opts.out ?? process.cwd();
  const out = targetOutDir(outRoot, 'linux', arch);
  const layout = linuxLayout(out, opts.name);
  if (layout.slug.length < 2) {
    throw new Error(
      `bunmaska build: a .deb package name needs at least 2 characters (got "${layout.slug}"); use a longer app name.`,
    );
  }
  const maintainer =
    opts.maintainer ?? `${opts.id ?? `com.bunmaska.${layout.slug}`} <noreply@bunmaska.dev>`;
  const description = opts.description ?? opts.name;
  const version = opts.version ?? BUNMASKA_VERSION;

  // Start clean: cpSync merges, so files an earlier build shipped would ship again.
  replaceBuildDir(layout.appDir, layout.engineIdPath);
  mkdirSync(dirname(layout.binPath), { recursive: true });
  mkdirSync(dirname(layout.launcherPath), { recursive: true });
  mkdirSync(dirname(layout.desktopPath), { recursive: true });

  await compileApp(opts.entry, layout.binPath, [`--target=bun-linux-${arch}`]);
  chmodSync(layout.binPath, 0o755);
  symlinkSync(posix.join('..', 'lib', layout.slug, layout.slug), layout.launcherPath);
  stageAppPayload(dirname(layout.binPath), { ...opts, version }, { os: 'linux', outRoot });

  writeFileSync(
    layout.desktopPath,
    buildDesktopEntry({ name: opts.name, slug: layout.slug, comment: description }),
  );

  if (opts.icon !== undefined) {
    mkdirSync(dirname(layout.iconPath), { recursive: true });
    copyFileSync(opts.icon, layout.iconPath);
  }

  writeFileSync(layout.engineIdPath, `${opts.engineId ?? 'system'}\n`);

  normalizeModes(layout.appDir);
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
