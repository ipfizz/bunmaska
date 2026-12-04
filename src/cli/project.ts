/** The project a CLI command runs in: its package.json, its entry and its engine pin. */

import { readFileSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import type { BunmaskaConfig } from '../common/config-schema';
import { classifyPin } from '../common/engine-id';
import { type Arch, currentArch, currentPlatform, type Platform } from '../common/platform';
import { resolveBuildEngineId } from './build-common';
import { err } from './io';

/** The project's package.json, or `{}` when it is absent or unreadable. */
export const readAppPackage = (dir: string = process.cwd()): Record<string, unknown> => {
  try {
    const pkg: unknown = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
    return typeof pkg === 'object' && pkg !== null ? (pkg as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** The name Electron's packagers give the app: `productName`, else `name` without its npm scope. */
export const readAppName = (): string | undefined => {
  const pkg = readAppPackage();
  const named = [pkg['productName'], pkg['name']].find(
    (value): value is string => typeof value === 'string' && value.length > 0,
  );
  return named?.replace(/^@[^/]+\//, '');
};

/** The app version from the project's package.json, or `0.0.0` if absent. */
export const readAppVersion = (): string => {
  const version = readAppPackage()['version'];
  return typeof version === 'string' ? version : '0.0.0';
};

/** Where an entry came from, so a missing one names what to fix. */
export type EntrySource = 'argument' | 'config' | 'package.json' | 'default';

export type ResolvedEntry = { readonly entry: string; readonly source: EntrySource };

const packageMain = (dir: string): string | undefined => {
  const main = readAppPackage(dir)['main'];
  return typeof main === 'string' && main.length > 0 ? main : undefined;
};

/** A directory runs its package.json `main`, else its `index.js`, as `electron <dir>` does. */
export const entryOf = (path: string, cwd: string = process.cwd()): string => {
  const dir = resolve(cwd, path);
  try {
    if (!statSync(dir).isDirectory()) {
      return path;
    }
  } catch {
    return path;
  }
  return relative(cwd, join(dir, packageMain(dir) ?? 'index.js'));
};

/** The argument, then the config's `entry`, then package.json's `main`, then `fallback`. */
export const resolveEntry = (
  explicit: string | undefined,
  config: BunmaskaConfig,
  fallback?: string,
  cwd: string = process.cwd(),
): ResolvedEntry | undefined => {
  if (explicit !== undefined) {
    return { entry: entryOf(explicit, cwd), source: 'argument' };
  }
  if (config.entry !== undefined) {
    return { entry: config.entry, source: 'config' };
  }
  const main = packageMain(cwd);
  if (main !== undefined) {
    return { entry: main, source: 'package.json' };
  }
  return fallback === undefined ? undefined : { entry: fallback, source: 'default' };
};

/** The project's engine pin for `target`; any other pin warns and falls back to the system WebKit. */
export const resolveProjectEngine = (
  config: BunmaskaConfig,
  command: string,
  target: { readonly os: Platform; readonly arch: Arch } = {
    os: currentPlatform(),
    arch: currentArch(),
  },
): { engineId: string; embed: boolean } => {
  const webkitPin = config.engine?.webkit;
  const engineId = resolveBuildEngineId(webkitPin, target);
  const pin = webkitPin === undefined ? undefined : classifyPin(webkitPin, target);
  if (pin?.kind === 'foreign') {
    err(
      `bunmaska ${command}: engine pin ${webkitPin} is built for ${pin.ref.os}-${pin.ref.arch}, ` +
        `not ${target.os}-${target.arch}. Using the system WebKit.`,
    );
  } else if (pin?.kind === 'malformed') {
    err(
      `bunmaska ${command}: engine pin ${JSON.stringify(webkitPin)} is not a full engine id ` +
        `for ${target.os}-${target.arch} (see bunmaska engine available). Using the system WebKit.`,
    );
  }
  return { engineId, embed: config.engine?.embed === true };
};
