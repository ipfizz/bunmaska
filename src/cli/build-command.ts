import { createPrivateKey } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, extname, join, resolve } from 'node:path';
import { configChannel } from '../common/config-schema';
import { parseEngineId } from '../common/engine-id';
import { linkApp } from '../common/engine-links';
import { engineDir, enginesPath, isInstalled } from '../common/engine-store';
import { assertSafeBundleName } from '../common/manifest';
import { currentArch, currentPlatform, type Platform } from '../common/platform';
import { appDescription, authorName, ICON_TYPES, resolveBuildEngineId } from './build-common';
import { buildLinuxApp } from './build-linux';
import { type BuildMacAppOptions, buildMacApp } from './build-macos';
import { buildWindowsApp } from './build-windows';
import { loadConfig } from './config';
import { debMaintainer } from './deb';
import { err, out } from './io';
import type { BuildDmg } from './mac-dmg';
import type { SignApp } from './mac-codesign';
import type { ConvertIcon } from './mac-icon';
import { notarizeApp, notarizeAuthFromEnv } from './notarize';
import { type BuildTarget, type Command, resolveTarget } from './parse-args';
import { readAppPackage, readAppVersion, resolveProjectEngine } from './project';
import { buildRenderer } from './renderer-build';
import type { runApp } from './run';
import { emitUpdateArtifact } from './update-artifact';

const deriveName = (entry: string): string => {
  const base = entry.split(/[\\/]/).pop() ?? entry;
  const stem = base.replace(/\.[^.]+$/, '');
  return stem.length > 0 ? stem : 'BunmaskaApp';
};

/** Hosts each target builds on: codesign is macOS-only; Windows has no exec bit or dependable tar. */
const BUILD_HOSTS: Readonly<Record<BuildTarget, readonly Platform[]>> = {
  macos: ['macos'],
  linux: ['macos', 'linux'],
  windows: ['macos', 'linux', 'windows'],
};

/** Notarizes a built .app (zip, submit --wait, staple). */
type NotarizeHook = (appPath: string) => Promise<void>;

export type DispatchDeps = {
  readonly buildMac?: (opts: BuildMacAppOptions) => Promise<string>;
  readonly buildLinux?: typeof buildLinuxApp;
  readonly buildWindows?: typeof buildWindowsApp;
  readonly runApp?: typeof runApp;
  readonly signApp?: SignApp;
  readonly notarize?: NotarizeHook;
  readonly convertIcon?: ConvertIcon;
  readonly buildDmg?: BuildDmg;
};

/** The `--update` feed to emit beside the bundle. */
type UpdateFeed = { readonly channel: string; readonly signingKeyPem: string | undefined };

/** Emit the `.tar.zst` + `update.json` (+ `.sig`) feed when there is one. */
const maybeEmitUpdate = async (
  feed: UpdateFeed | undefined,
  bundlePath: string,
  name: string,
  target: BuildTarget,
): Promise<void> => {
  if (feed === undefined) {
    return;
  }
  const { signingKeyPem } = feed;
  if (signingKeyPem === undefined) {
    err(
      'bunmaska build: WARNING: the update feed is UNSIGNED (no --update-key). ' +
        'The runtime autoUpdater refuses unsigned updates; sign with ' +
        '--update-key <private.pem> (generate a pair with `bunmaska keygen`).',
    );
  }
  const result = await emitUpdateArtifact({
    bundlePath,
    outDir: dirname(bundlePath),
    name,
    version: readAppVersion(),
    channel: feed.channel,
    os: target,
    // buildWindowsApp always compiles bun-windows-x64, whatever the host.
    arch: target === 'windows' ? 'x64' : currentArch(),
    ...(signingKeyPem === undefined ? {} : { signingKeyPem }),
  });
  out(result.artifactPath);
  out(result.manifestPath);
  if (result.sigPath !== undefined) {
    out(result.sigPath);
  }
  if (result.manifestSigPath !== undefined) {
    out(result.manifestSigPath);
  }
};

export const runBuild = async (
  command: Extract<Command, { kind: 'build' }>,
  deps: DispatchDeps,
): Promise<number> => {
  const { config, configPath } = await loadConfig(process.cwd());
  const entry = command.entry ?? config.entry;
  if (entry === undefined) {
    err(
      'bunmaska build: missing <entry.ts> - pass it explicitly or set `entry` in bunmaska.config.ts.',
    );
    return 1;
  }
  const target = resolveTarget(command.options.target);
  if (!BUILD_HOSTS[target].includes(currentPlatform())) {
    err(
      `bunmaska build: --target ${target} needs a ${BUILD_HOSTS[target].join(' or ')} host (this host is ${currentPlatform()}).`,
    );
    return 1;
  }
  const targetPin = resolveBuildEngineId(config.engine?.webkit, {
    os: target,
    arch: target === 'windows' ? 'x64' : currentArch(),
  });
  if (targetPin !== 'system' && parseEngineId(targetPin).engine === 'cef') {
    // ponytail: packaged Blink waits on helper signing + the entitlements audit (D048 phase 2).
    err(
      `bunmaska build: the Blink engine ${targetPin} runs under dev and run only so far, so a ` +
        `${target} build cannot ship it. Remove the pin to build.`,
    );
    return 1;
  }
  const macOnly: readonly [string, boolean, string][] = [
    ['--sign', command.options.sign !== undefined, 'codesign'],
    ['--notarize', command.options.notarize === true, 'notarytool'],
    ['--dmg', command.options.dmg === true, 'hdiutil'],
  ];
  for (const [flag, given, tool] of macOnly) {
    if (given && target !== 'macos') {
      err(`bunmaska build: ${flag} is macOS-only (${tool}), with a macOS target on a macOS host.`);
      return 1;
    }
  }
  if (
    command.options.notarize === true &&
    (command.options.sign === undefined || command.options.sign === '-')
  ) {
    err(
      'bunmaska build: --notarize requires --sign with a Developer ID identity ' +
        '(Apple rejects unsigned and ad-hoc signed apps).',
    );
    return 1;
  }

  if (command.options.embedEngine !== undefined && target !== 'windows') {
    err('bunmaska build: --embed-engine is Windows-only.');
    return 1;
  }

  const name = command.options.name ?? config.name ?? deriveName(entry);
  const id = command.options.id ?? config.id;
  let icon = command.options.icon ?? config.icon;
  const iconTypes = ICON_TYPES[target];
  if (icon !== undefined && !iconTypes.includes(extname(icon).toLowerCase())) {
    // One config serves every target, so only an explicit --icon of the wrong type is an error.
    if (command.options.icon !== undefined) {
      err(`bunmaska build: --icon for ${target} must be ${iconTypes.join(' or ')} (got ${icon}).`);
      return 1;
    }
    err(
      `bunmaska build: skipping the config icon ${icon}; ${target} needs ${iconTypes.join(' or ')}.`,
    );
    icon = undefined;
  }

  const { update, updateKey, channel } = command.options;
  if (update !== true && (updateKey !== undefined || channel !== undefined)) {
    err('bunmaska build: --update-key and --channel need --update.');
    return 1;
  }
  // Fail fast on an unusable signing key or name rather than after the full build.
  let signingKeyPem: string | undefined;
  if (updateKey !== undefined) {
    let keyType: string | undefined;
    try {
      signingKeyPem = readFileSync(updateKey, 'utf8');
      keyType = createPrivateKey(signingKeyPem).asymmetricKeyType;
    } catch {
      // Reported below.
    }
    if (keyType !== 'ed25519') {
      err(
        `bunmaska build: --update-key ${updateKey} is not a readable Ed25519 private key, the ` +
          'only kind the autoUpdater verifies (bunmaska keygen writes one as update-signing-key.pem).',
      );
      return 1;
    }
  }
  if (update === true) {
    try {
      assertSafeBundleName(name);
    } catch (error) {
      err(`bunmaska build: --update cannot ship this app name: ${(error as Error).message}.`);
      return 1;
    }
  }
  // Baked even without --update: the binary shipped first is the one later feeds must match.
  const builtChannel = channel ?? configChannel(config);
  const feed = update === true ? { channel: builtChannel, signingKeyPem } : undefined;

  // A configured renderer builds first and ships as `renderer/` with the app's files;
  // nothing else in the build copies it (assets come from the entry's folder).
  let rendererDir: string | undefined;
  const rendererConfig = config.renderer;
  if (rendererConfig !== undefined) {
    const rendererResult = await buildRenderer(process.cwd(), rendererConfig, 'production');
    rendererDir = rendererResult.outDir;
    out(`renderer built (${rendererResult.written.join(', ')})`);
  }
  const payload = {
    ...(rendererDir !== undefined ? { rendererDir } : {}),
    ...(config.preload !== undefined ? { preloads: config.preload } : {}),
    ...(config.assets !== undefined ? { assets: config.assets } : {}),
  };

  if (target === 'linux') {
    const { engineId, embed } = resolveProjectEngine(config, 'build', {
      os: 'linux',
      arch: currentArch(),
    });
    if (embed) {
      // Embedding drops the .deb's WebKitGTK Depends, so no engine crashes a clean box.
      // ponytail: Linux refuses engine.embed; copy the store engine in, as Windows does.
      err('bunmaska build: engine.embed is not supported on Linux yet; remove it or set it false.');
      return 1;
    }
    if (engineId !== 'system') {
      // ponytail: Linux pins are dev-only until build-engine.yml packs and publishes an engine.
      err(
        `bunmaska build: baking ${engineId}, but no Linux engine is on the engine feed yet: ` +
          'users who have not installed it themselves run their system WebKitGTK.',
      );
    }
    const maintainer = debMaintainer(readAppPackage()['author']);
    const description = appDescription(readAppPackage()['description'], name);
    const result = await (deps.buildLinux ?? buildLinuxApp)({
      entry,
      name,
      engineId,
      version: readAppVersion(),
      channel: builtChannel,
      description,
      ...(maintainer !== undefined ? { maintainer } : {}),
      ...(id !== undefined ? { id } : {}),
      ...(command.options.out !== undefined ? { out: command.options.out } : {}),
      ...(icon !== undefined ? { icon } : {}),
      ...payload,
    });
    out(result.appDir);
    out(result.tarball);
    out(result.deb);
    await maybeEmitUpdate(feed, result.appDir, name, 'linux');
    return 0;
  }

  if (target === 'windows') {
    const { engineId, embed } = resolveProjectEngine(config, 'build', {
      os: 'windows',
      arch: 'x64',
    });
    let embedEngine = command.options.embedEngine;
    if (embedEngine === undefined && embed) {
      const root = enginesPath();
      if (engineId === 'system' || !isInstalled(root, engineId)) {
        err(
          `bunmaska build: engine.embed needs the pinned engine installed (${engineId}); ` +
            'run bunmaska engine install <engine-id> first.',
        );
        return 1;
      }
      embedEngine = join(engineDir(root, engineId), 'lib');
      // Builds never launch the engine, so only this link stops a prune from deleting it.
      linkApp(root, resolve(configPath ?? 'bunmaska.config.ts'), engineId);
    }
    const result = await (deps.buildWindows ?? buildWindowsApp)({
      entry,
      name,
      engineId,
      version: readAppVersion(),
      channel: builtChannel,
      publisher: authorName(readAppPackage()['author']) ?? name,
      ...(command.options.out !== undefined ? { out: command.options.out } : {}),
      ...(icon !== undefined ? { icon } : {}),
      ...(embedEngine !== undefined ? { embedEngine } : {}),
      ...payload,
    });
    out(result.appDir);
    out(result.exePath);
    out(result.zip);
    await maybeEmitUpdate(feed, result.appDir, name, 'windows');
    return 0;
  }

  let notarize: NotarizeHook | undefined;
  if (command.options.notarize === true) {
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
  const buildMac = deps.buildMac ?? buildMacApp;
  const appPath = await buildMac({
    entry,
    name,
    version: readAppVersion(),
    channel: builtChannel,
    ...(id !== undefined ? { id } : {}),
    ...(command.options.out !== undefined ? { out: command.options.out } : {}),
    ...(icon !== undefined ? { icon } : {}),
    ...(command.options.sign !== undefined ? { sign: command.options.sign } : {}),
    ...(command.options.dmg === true ? { dmg: true } : {}),
    ...(notarize !== undefined ? { notarize } : {}),
    ...(deps.signApp !== undefined ? { signApp: deps.signApp } : {}),
    ...(deps.convertIcon !== undefined ? { convertIcon: deps.convertIcon } : {}),
    ...(deps.buildDmg !== undefined ? { buildDmg: deps.buildDmg } : {}),
    ...payload,
    ...(config.mac !== undefined ? { mac: config.mac } : {}),
  });
  out(appPath);
  await maybeEmitUpdate(feed, appPath, name, 'macos');
  return 0;
};
