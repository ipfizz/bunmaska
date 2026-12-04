import { createPrivateKey } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { type BunmaskaConfig, configChannel } from '../common/config-schema';
import { parseEngineId } from '../common/engine-id';
import { assertSafeBundleName } from '../common/manifest';
import { currentArch, currentPlatform, type Platform } from '../common/platform';
import {
  type BuildRequest,
  ICON_TYPES,
  resolveBuildEngineId,
  type TargetBuild,
} from './build-common';
import { type buildLinuxApp, linuxBuild } from './build-linux';
import { type MacBuildDeps, macBuild } from './build-macos';
import { type buildWindowsApp, windowsBuild } from './build-windows';
import { loadConfig } from './config';
import { err, out } from './io';
import { type BuildTarget, type Command, resolveTarget } from './parse-args';
import { readAppName, readAppPackage, readAppVersion, resolveEntry } from './project';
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

export type DispatchDeps = MacBuildDeps & {
  readonly buildLinux?: typeof buildLinuxApp;
  readonly buildWindows?: typeof buildWindowsApp;
  readonly runApp?: typeof runApp;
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

/** The flags' refusals that need no target code, in the order a user fixes them. */
const flagProblem = (
  options: Extract<Command, { kind: 'build' }>['options'],
  target: BuildTarget,
  config: BunmaskaConfig,
): string | undefined => {
  if (!BUILD_HOSTS[target].includes(currentPlatform())) {
    return `bunmaska build: --target ${target} needs a ${BUILD_HOSTS[target].join(' or ')} host (this host is ${currentPlatform()}).`;
  }
  const targetPin = resolveBuildEngineId(config.engine?.webkit, {
    os: target,
    arch: target === 'windows' ? 'x64' : currentArch(),
  });
  if (targetPin !== 'system' && parseEngineId(targetPin).engine === 'cef') {
    // ponytail: packaged Blink waits on helper signing + the entitlements audit (D048 phase 2).
    return (
      `bunmaska build: the Blink engine ${targetPin} runs under dev and run only so far, so a ` +
      `${target} build cannot ship it. Remove the pin to build.`
    );
  }
  const macOnly: readonly [string, boolean, string][] = [
    ['--sign', options.sign !== undefined, 'codesign'],
    ['--notarize', options.notarize === true, 'notarytool'],
    ['--dmg', options.dmg === true, 'hdiutil'],
  ];
  for (const [flag, given, tool] of macOnly) {
    if (given && target !== 'macos') {
      return `bunmaska build: ${flag} is macOS-only (${tool}), with a macOS target on a macOS host.`;
    }
  }
  if (options.notarize === true && (options.sign === undefined || options.sign === '-')) {
    return (
      'bunmaska build: --notarize requires --sign with a Developer ID identity ' +
      '(Apple rejects unsigned and ad-hoc signed apps).'
    );
  }
  if (options.embedEngine !== undefined && target !== 'windows') {
    return 'bunmaska build: --embed-engine is Windows-only.';
  }
  const { update, updateKey, channel } = options;
  if (update !== true && (updateKey !== undefined || channel !== undefined)) {
    return 'bunmaska build: --update-key and --channel need --update.';
  }
  return undefined;
};

/** The `--update-key` PEM, or a refusal: only an Ed25519 key signs a feed autoUpdater accepts. */
const readSigningKey = (updateKey: string): { pem: string } | { problem: string } => {
  try {
    const pem = readFileSync(updateKey, 'utf8');
    if (createPrivateKey(pem).asymmetricKeyType === 'ed25519') {
      return { pem };
    }
  } catch {
    // Reported below.
  }
  return {
    problem:
      `bunmaska build: --update-key ${updateKey} is not a readable Ed25519 private key, the ` +
      'only kind the autoUpdater verifies (bunmaska keygen writes one as update-signing-key.pem).',
  };
};

/** Everything a build can refuse without building, resolved into one {@link BuildRequest}. */
const buildRequest = (
  command: Extract<Command, { kind: 'build' }>,
  config: BunmaskaConfig,
  configPath: string | undefined,
): { request: BuildRequest; feed: UpdateFeed | undefined } | { problem: string } => {
  const { options } = command;
  const entry = resolveEntry(command.entry, config)?.entry;
  if (entry === undefined) {
    return {
      problem:
        'bunmaska build: missing <entry.ts> - pass it explicitly or set `entry` in bunmaska.config.ts.',
    };
  }
  const target = resolveTarget(options.target);
  const problem = flagProblem(options, target, config);
  if (problem !== undefined) {
    return { problem };
  }
  const name = options.name ?? config.name ?? readAppName() ?? deriveName(entry);
  let icon = options.icon ?? config.icon;
  const iconTypes = ICON_TYPES[target];
  if (icon !== undefined && !iconTypes.includes(extname(icon).toLowerCase())) {
    // One config serves every target, so only an explicit --icon of the wrong type is an error.
    if (options.icon !== undefined) {
      return {
        problem: `bunmaska build: --icon for ${target} must be ${iconTypes.join(' or ')} (got ${icon}).`,
      };
    }
    err(
      `bunmaska build: skipping the config icon ${icon}; ${target} needs ${iconTypes.join(' or ')}.`,
    );
    icon = undefined;
  }
  // Fail fast on an unusable signing key or name rather than after the full build.
  const key = options.updateKey === undefined ? undefined : readSigningKey(options.updateKey);
  if (key !== undefined && 'problem' in key) {
    return key;
  }
  if (options.update === true) {
    try {
      assertSafeBundleName(name);
    } catch (error) {
      return {
        problem: `bunmaska build: --update cannot ship this app name: ${(error as Error).message}.`,
      };
    }
  }
  // Baked even without --update: the binary shipped first is the one later feeds must match.
  const channel = options.channel ?? configChannel(config);
  const request: BuildRequest = {
    entry,
    name,
    id: options.id ?? config.id,
    icon,
    out: options.out,
    version: readAppVersion(),
    channel,
    config,
    configPath,
    options,
    pkg: readAppPackage(),
  };
  const feed = options.update === true ? { channel, signingKeyPem: key?.pem } : undefined;
  return { request, feed };
};

export const runBuild = async (
  command: Extract<Command, { kind: 'build' }>,
  deps: DispatchDeps,
): Promise<number> => {
  const { config, configPath } = await loadConfig(process.cwd());
  const settled = buildRequest(command, config, configPath);
  if ('problem' in settled) {
    err(settled.problem);
    return 1;
  }
  const { request, feed } = settled;
  const target = resolveTarget(command.options.target);
  const build: TargetBuild =
    target === 'linux'
      ? linuxBuild(request, deps.buildLinux)
      : target === 'windows'
        ? windowsBuild(request, deps.buildWindows)
        : macBuild(request, deps);
  if ('problem' in build) {
    err(build.problem);
    return 1;
  }

  // A configured renderer ships as `renderer/` with the app's files. It builds into a fresh
  // folder, so a dev session's leftovers in its outDir never ship.
  const renderer = config.renderer;
  const staging =
    renderer === undefined ? undefined : mkdtempSync(join(tmpdir(), 'bunmaska-renderer-'));
  let bundle: string;
  try {
    if (renderer !== undefined && staging !== undefined) {
      const built = await buildRenderer(process.cwd(), renderer, 'production', {
        outDir: staging,
      });
      out(`renderer built (${built.written.join(', ')})`);
    }
    bundle = await build.run({
      ...(staging !== undefined ? { rendererDir: staging } : {}),
      ...(config.preload !== undefined ? { preloads: config.preload } : {}),
      ...(config.assets !== undefined ? { assets: config.assets } : {}),
    });
  } finally {
    if (staging !== undefined) {
      rmSync(staging, { recursive: true, force: true });
    }
  }
  await maybeEmitUpdate(feed, bundle, request.name, target);
  return 0;
};
