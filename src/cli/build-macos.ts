import {
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, extname, join, posix, relative } from 'node:path';
import type { BunmaskaMacConfig } from '../common/config-mac';
import { currentArch } from '../common/platform';
import { BUNMASKA_VERSION } from '../common/version';
import {
  type AppPayload,
  appSlug,
  assertIcon,
  type BuildRequest,
  compileApp,
  replaceBuildDir,
  stageAppPayload,
  type TargetBuild,
  targetOutDir,
} from './build-common';
import { err, out } from './io';
import { type BuildDmg, buildDmg } from './mac-dmg';
import { codesignApp, type SignApp } from './mac-codesign';
import { type ConvertIcon, convertPngToIcns } from './mac-icon';
import { buildInfoPlist } from './mac-plist';
import { notarizeApp, notarizeAuthFromEnv } from './notarize';

export const defaultBundleId = (name: string): string => `com.bunmaska.${appSlug(name, undefined)}`;

export type AppBundleLayout = {
  readonly appDir: string;
  readonly contentsDir: string;
  readonly macosDir: string;
  /** The app's own files: `app.getAppPath()` and `process.resourcesPath` in the built app. */
  readonly resourcesDir: string;
  readonly frameworksDir: string;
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
    frameworksDir: join(contentsDir, 'Frameworks'),
    executablePath: join(macosDir, name),
    infoPlistPath: join(contentsDir, 'Info.plist'),
    iconFileName,
    iconPath: join(resourcesDir, iconFileName),
  };
};

/**
 * codesign signs code only in code locations, one flat folder each, and seals Resources as data
 * (Apple, "Placing content in a bundle"): each dylib moves into Frameworks and a relative link
 * keeps the path it shipped at, so `join(app.getAppPath(), 'native/x.dylib')` still loads.
 */
const moveDylibsToFrameworks = (layout: AppBundleLayout): void => {
  const moved = new Map<string, string>();
  for (const path of readdirSync(layout.resourcesDir, { recursive: true, encoding: 'utf8' })) {
    const from = join(layout.resourcesDir, path);
    if (extname(path).toLowerCase() !== '.dylib' || !lstatSync(from).isFile()) {
      continue;
    }
    const name = basename(path);
    const earlier = moved.get(name);
    if (earlier !== undefined) {
      throw new Error(
        `bunmaska build: ${earlier} and ${path} would both ship as Contents/Frameworks/${name}; rename one.`,
      );
    }
    moved.set(name, path);
    const to = join(layout.frameworksDir, name);
    mkdirSync(layout.frameworksDir, { recursive: true });
    renameSync(from, to);
    symlinkSync(relative(dirname(from), to), from);
  }
};

export type BuildMacAppOptions = Omit<AppPayload, 'version'> & {
  readonly id?: string;
  readonly out?: string;
  /** App icon: a `.icns` (copied as-is) or a `.png` (converted to `.icns`). */
  readonly icon?: string;
  /** Sign with this identity and the hardened runtime (`-` = ad hoc); else an ad-hoc seal. */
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
  /** The config's URL schemes, Info.plist keys and entitlements. */
  readonly mac?: BunmaskaMacConfig;
};

/** The `.icns` to ship, converted from a PNG before a build clears or compiles anything. */
const readyIcon = async (icon: string, convert: ConvertIcon): Promise<Uint8Array> => {
  assertIcon(icon, 'macos');
  if (!icon.toLowerCase().endsWith('.png')) {
    return readFileSync(icon);
  }
  const work = mkdtempSync(join(tmpdir(), 'bunmaska-icns-'));
  try {
    await convert(icon, join(work, 'icon.icns'));
    return readFileSync(join(work, 'icon.icns'));
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
};

export const buildMacApp = async (opts: BuildMacAppOptions): Promise<string> => {
  const icns =
    opts.icon === undefined
      ? undefined
      : await readyIcon(opts.icon, opts.convertIcon ?? convertPngToIcns);
  const outRoot = opts.out ?? process.cwd();
  const out = targetOutDir(outRoot, 'macos', currentArch());
  const bundleId = opts.id ?? defaultBundleId(opts.name);
  const version = opts.version ?? BUNMASKA_VERSION;
  const layout = appBundleLayout(out, opts.name);

  // Start clean: cpSync merges, so files an earlier build shipped would ship again.
  replaceBuildDir(layout.appDir, layout.infoPlistPath);
  mkdirSync(layout.macosDir, { recursive: true });
  mkdirSync(layout.resourcesDir, { recursive: true });

  await compileApp(opts.entry, layout.executablePath);
  chmodSync(layout.executablePath, 0o755);
  stageAppPayload(layout.resourcesDir, { ...opts, version }, { os: 'macos', outRoot });
  moveDylibsToFrameworks(layout);

  if (icns !== undefined) {
    writeFileSync(layout.iconPath, icns);
  }
  const plist = buildInfoPlist({
    ...opts.mac,
    name: opts.name,
    bundleId,
    version,
    // CFBundleIconFile is the base name WITHOUT extension, per macOS convention.
    ...(icns !== undefined ? { iconFile: opts.name } : {}),
  });
  writeFileSync(layout.infoPlistPath, plist);

  // Sign last so the seal covers the final bundle; without one Gatekeeper calls a download damaged.
  await (opts.signApp ?? codesignApp)(opts.sign, layout.appDir, opts.mac?.entitlements);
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

/** The seams a macOS build takes: the builder and its signing, icon, .dmg and notarization steps. */
export type MacBuildDeps = Pick<BuildMacAppOptions, 'signApp' | 'convertIcon' | 'buildDmg'> & {
  readonly buildMac?: (opts: BuildMacAppOptions) => Promise<string>;
  readonly notarize?: (appPath: string) => Promise<void>;
};

/** `bunmaska build --target macos`: the notarization sign-in, then the signed `.app`. */
export const macBuild = (req: BuildRequest, deps: MacBuildDeps = {}): TargetBuild => {
  let notarize: ((appPath: string) => Promise<void>) | undefined;
  if (req.options.notarize === true) {
    const auth = notarizeAuthFromEnv(process.env);
    if (auth === undefined) {
      err(
        'bunmaska build: notarization needs BUNMASKA_NOTARIZE_PROFILE (a notarytool keychain ' +
          'profile) or an App Store Connect API key (BUNMASKA_NOTARIZE_KEY, _KEY_ID, _ISSUER); ' +
          'an Apple ID password would sit on its command line - see docs. Skipping notarization.',
      );
    } else {
      notarize = deps.notarize ?? ((app: string): Promise<void> => notarizeApp(app, auth));
    }
  }
  const { sign, dmg } = req.options;
  return {
    run: async (payload) => {
      const appPath = await (deps.buildMac ?? buildMacApp)({
        entry: req.entry,
        name: req.name,
        version: req.version,
        channel: req.channel,
        ...(req.id !== undefined ? { id: req.id } : {}),
        ...(req.out !== undefined ? { out: req.out } : {}),
        ...(req.icon !== undefined ? { icon: req.icon } : {}),
        ...(sign !== undefined ? { sign } : {}),
        ...(dmg === true ? { dmg: true } : {}),
        ...(notarize !== undefined ? { notarize } : {}),
        ...(deps.signApp !== undefined ? { signApp: deps.signApp } : {}),
        ...(deps.convertIcon !== undefined ? { convertIcon: deps.convertIcon } : {}),
        ...(deps.buildDmg !== undefined ? { buildDmg: deps.buildDmg } : {}),
        ...payload,
        ...(req.config.mac !== undefined ? { mac: req.config.mac } : {}),
      });
      out(appPath);
      return appPath;
    },
  };
};
