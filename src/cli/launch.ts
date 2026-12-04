/** What `bunmaska dev` and `run` check and pass before they launch an app. */

import { existsSync } from 'node:fs';
import type { BunmaskaConfig } from '../common/config-schema';
import { classifyPin } from '../common/engine-id';
import { blinkPinProblem, enginesPath, isInstalled } from '../common/engine-store';
import { BunmaskaError } from '../common/errors';
import { type Arch, currentArch, currentPlatform, type Platform } from '../common/platform';
import { type EntrySource, type ResolvedEntry, resolveProjectEngine } from './project';

const ENTRY_FROM: Readonly<Record<EntrySource, string>> = {
  argument: '',
  config: ' (the "entry" in bunmaska.config.ts)',
  'package.json': ' (the "main" in package.json)',
  default: '; pass the entry, or set "entry" in bunmaska.config.ts',
};

/**
 * Windows ships no WebKit, so an app with no engine to load dies at its first window. Each
 * problem names the commands that fix it.
 */
export const windowsEngineProblem = (
  pin: string | undefined,
  host: { readonly os: Platform; readonly arch: Arch },
  installed: (id: string) => boolean,
  env: Readonly<Record<string, string | undefined>>,
): string | undefined => {
  // BUNMASKA_WEBKIT_PATH stays an internal hatch for CI (D041), so it is never suggested.
  if (host.os !== 'windows' || (env['BUNMASKA_WEBKIT_PATH'] ?? '') !== '') {
    return undefined;
  }
  if (pin !== undefined && classifyPin(pin, host).kind === 'usable') {
    return installed(pin)
      ? undefined
      : `the pinned engine ${pin} is not installed: run bunmaska engine install ${pin}`;
  }
  return (
    'Windows has no system WebKit, so this app needs an engine: list them with ' +
    'bunmaska engine available, then run bunmaska engine install <id> and bunmaska engine use <id>, ' +
    'which prints the line to add to bunmaska.config.ts'
  );
};

/**
 * The env that launches `entry` on the project's engine, after refusing what cannot start here.
 * Both pin names: an inherited BUNMASKA_ENGINE_ID would otherwise outrank the alias.
 */
export const launchEnv = (
  command: 'dev' | 'run',
  { entry, source }: ResolvedEntry,
  config: BunmaskaConfig,
): Record<string, string> => {
  if (!existsSync(entry)) {
    throw new BunmaskaError(`bunmaska ${command}: ${entry} does not exist${ENTRY_FROM[source]}.`, {
      code: 'ERR_ENTRY_NOT_FOUND',
    });
  }
  const pin = config.engine?.webkit;
  const host = { os: currentPlatform(), arch: currentArch() };
  const pinClass = pin === undefined ? undefined : classifyPin(pin, host);
  if (pin !== undefined && (pinClass?.kind === 'usable' || pinClass?.kind === 'foreign')) {
    const problem = blinkPinProblem(pin, pinClass.ref, host, isInstalled(enginesPath(), pin));
    if (problem !== undefined) {
      throw new BunmaskaError(`bunmaska ${command}: ${problem}.`, { code: 'ERR_ENGINE_MISSING' });
    }
  }
  const missing = windowsEngineProblem(
    pin,
    host,
    (id) => isInstalled(enginesPath(), id),
    process.env,
  );
  if (missing !== undefined) {
    throw new BunmaskaError(`bunmaska ${command}: ${missing}.`, { code: 'ERR_ENGINE_MISSING' });
  }
  const { engineId } = resolveProjectEngine(config, command);
  return engineId === 'system'
    ? {}
    : { BUNMASKA_ENGINE_ID: engineId, BUNMASKA_WEBKIT_ID: engineId };
};
