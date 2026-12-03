import {
  copyFileSync,
  cpSync,
  chmodSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join, posix } from 'node:path';
import { slugifyName } from '../common/manifest';
import { BUNMASKA_VERSION } from '../common/version';
import {
  bundlePreloadAssets,
  copyAppAssets,
  sourceDirDefine,
  writeAppManifest,
} from './app-assets';
import { type BuildDmg, buildDmg } from './mac-dmg';
import { codesignApp, type SignApp } from './mac-codesign';
import { type ConvertIcon, convertPngToIcns } from './mac-icon';
import { buildInfoPlist } from './mac-plist';
import { runTool } from './run-tool';

export const defaultBundleId = (name: string): string => `com.bunmaska.${slugifyName(name)}`;

export type AppBundleLayout = {
  readonly appDir: string;
  readonly contentsDir: string;
  readonly macosDir: string;
  readonly resourcesDir: string;
  readonly executablePath: string;
  readonly infoPlistPath: string;
  readonly iconFileName: string;
  readonly iconPath: string;
};

export const appBundleLayout = (out: string, name: string): AppBundleLayout => {
  const { join } = posix;
  const appDir = join(out, `${name}.app`);
  const contentsDir = join(appDir, 'Contents');
  const macosDir = join(contentsDir, 'MacOS');
  const resourcesDir = join(contentsDir, 'Resources');
  const iconFileName = `${name}.icns`;
  return {
    appDir,
    contentsDir,
    macosDir,
    resourcesDir,
    executablePath: join(macosDir, name),
    infoPlistPath: join(contentsDir, 'Info.plist'),
    iconFileName,
    iconPath: join(resourcesDir, iconFileName),
  };
};

export type BuildMacAppOptions = {
  /** A built renderer directory to ship as `renderer/` beside the executable. */
  readonly rendererDir?: string;
  /** `bunmaska.config` preloads to pre-bundle beyond the ones whose path names a preload. */
  readonly preloads?: readonly string[];
  readonly entry: string;
  readonly name: string;
  readonly id?: string;
  readonly out?: string;
  /** App icon: a `.icns` (copied as-is) or a `.png` (converted to `.icns`). */
  readonly icon?: string;
  /** When set, code-sign the finished bundle with this identity (`-` = ad-hoc). */
  readonly sign?: string;
  /** When true, also produce an `<out>/<Name>.dmg` containing the signed bundle. */
  readonly dmg?: boolean;
  readonly signApp?: SignApp;
  readonly convertIcon?: ConvertIcon;
  readonly buildDmg?: BuildDmg;
  /** Notarize and staple the signed bundle; runs before the `.dmg` is built. */
  readonly notarize?: (appPath: string) => Promise<void>;
  /** The app's own version for Info.plist; defaults to the framework version. */
  readonly version?: string;
  /** The update channel the app is built for (default `stable`); autoUpdater holds feeds to it. */
  readonly channel?: string;
};

const compileBinary = (entry: string, outfile: string): Promise<void> =>
  runTool('bun build --compile', [
    process.execPath,
    'build',
    entry,
    '--compile',
    ...sourceDirDefine(entry),
    '--outfile',
    outfile,
  ]);

export const buildMacApp = async (opts: BuildMacAppOptions): Promise<string> => {
  const out = opts.out ?? process.cwd();
  const bundleId = opts.id ?? defaultBundleId(opts.name);
  const version = opts.version ?? BUNMASKA_VERSION;
  const layout = appBundleLayout(out, opts.name);

  // Start clean: cpSync merges, so files an earlier build shipped would ship again.
  rmSync(layout.appDir, { recursive: true, force: true });
  mkdirSync(layout.macosDir, { recursive: true });
  mkdirSync(layout.resourcesDir, { recursive: true });

  await compileBinary(opts.entry, layout.executablePath);
  chmodSync(layout.executablePath, 0o755);

  copyAppAssets(opts.entry, layout.macosDir);
  bundlePreloadAssets(opts.entry, layout.macosDir, opts.preloads);
  writeAppManifest(layout.macosDir, opts.entry, opts.name, version, opts.channel);
  if (opts.rendererDir !== undefined) {
    cpSync(opts.rendererDir, join(layout.macosDir, 'renderer'), { recursive: true });
  }

  let iconFile: string | undefined;
  if (opts.icon !== undefined) {
    if (!existsSync(opts.icon)) {
      throw new Error(`bunmaska build: icon not found: ${opts.icon}`);
    }
    if (opts.icon.toLowerCase().endsWith('.png')) {
      const convertIcon = opts.convertIcon ?? convertPngToIcns;
      await convertIcon(opts.icon, layout.iconPath);
    } else {
      copyFileSync(opts.icon, layout.iconPath);
    }
    // CFBundleIconFile is the base name WITHOUT extension, per macOS convention.
    iconFile = opts.name;
  }

  const plist = buildInfoPlist(
    iconFile === undefined
      ? { name: opts.name, bundleId, version }
      : { name: opts.name, bundleId, version, iconFile },
  );
  writeFileSync(layout.infoPlistPath, plist);

  // Sign last so the seal covers the final bundle.
  if (opts.sign !== undefined) {
    const signApp = opts.signApp ?? codesignApp;
    await signApp(opts.sign, layout.appDir);
  }
  if (opts.notarize !== undefined) {
    await opts.notarize(layout.appDir);
  }

  // The .dmg packages the final bundle, so it comes after signing and stapling.
  if (opts.dmg === true) {
    const dmg = opts.buildDmg ?? buildDmg;
    await dmg({ appDir: layout.appDir, name: opts.name, outDmg: join(out, `${opts.name}.dmg`) });
  }

  return layout.appDir;
};
