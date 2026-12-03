/** The project a CLI command runs in: its package.json and its engine pin. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { BunmaskaConfig } from '../common/config-schema';
import { classifyPin } from '../common/engine-id';
import { type Arch, currentArch, currentPlatform, type Platform } from '../common/platform';
import { resolveBuildEngineId } from './build-common';
import { err } from './io';

/** The project's package.json, or `{}` when it is absent or unreadable. */
export const readAppPackage = (): Record<string, unknown> => {
  try {
    const pkg: unknown = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8'));
    return typeof pkg === 'object' && pkg !== null ? (pkg as Record<string, unknown>) : {};
  } catch {
    return {};
  }
};

/** The app version from the project's package.json, or `0.0.0` if absent. */
export const readAppVersion = (): string => {
  const version = readAppPackage()['version'];
  return typeof version === 'string' ? version : '0.0.0';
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
