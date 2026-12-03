/** What `bunmaska dev` and `run` check and pass before they launch an app. */

import type { BunmaskaConfig } from '../common/config-schema';
import { classifyPin } from '../common/engine-id';
import { blinkPinProblem, enginesPath, isInstalled } from '../common/engine-store';
import { BunmaskaError } from '../common/errors';
import { currentArch, currentPlatform } from '../common/platform';
import { resolveProjectEngine } from './project';

/**
 * dev and run must forward the pin, or on Windows the app launches with no engine. Both
 * names: an inherited BUNMASKA_ENGINE_ID would otherwise outrank the alias.
 */
export const launchEngineEnv = (
  config: BunmaskaConfig,
  command: string,
): Record<string, string> => {
  const pin = config.engine?.webkit;
  const host = { os: currentPlatform(), arch: currentArch() };
  const pinClass = pin === undefined ? undefined : classifyPin(pin, host);
  if (pin !== undefined && (pinClass?.kind === 'usable' || pinClass?.kind === 'foreign')) {
    const problem = blinkPinProblem(pin, pinClass.ref, host, isInstalled(enginesPath(), pin));
    if (problem !== undefined) {
      throw new BunmaskaError(`bunmaska ${command}: ${problem}.`, { code: 'ERR_ENGINE_MISSING' });
    }
  }
  const { engineId } = resolveProjectEngine(config, command);
  return engineId === 'system'
    ? {}
    : { BUNMASKA_ENGINE_ID: engineId, BUNMASKA_WEBKIT_ID: engineId };
};
