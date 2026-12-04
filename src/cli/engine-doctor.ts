// `bunmaska doctor`: the runtime, the store and how this machine treats the project's pin.

import { type EngineFamily, parseEngineId } from '../common/engine-id';
import { blinkPinProblem, listInstalled } from '../common/engine-store';
import { currentArch, currentPlatform } from '../common/platform';
import { configPin, type EngineCommandDeps, failed, pinState } from './engine-command';

const FAMILY_NAMES: Readonly<Record<EngineFamily, string>> = {
  webkitgtk: 'WebKitGTK',
  webkit: 'WebKit',
  cef: 'Blink',
};

const doctor = async (target: string | undefined, deps: EngineCommandDeps): Promise<number> => {
  const installed = listInstalled(deps.root);
  deps.out('Bunmaska doctor');
  deps.out(`  bun:       ${Bun.version}`);
  deps.out(`  platform:  ${currentPlatform()}-${currentArch()}`);
  deps.out(`  store:     ${deps.root}`);
  deps.out(`  engines:   ${installed.length} installed`);
  const webkit = {
    macos: 'system WKWebView (on macOS only a Blink pin replaces it)',
    linux: 'WebKitGTK 6.0 (system soname libwebkitgtk-6.0.so.4)',
    windows: 'WinCairo WebKit (no system WebKit: bundle one or pin an installed engine)',
  }[currentPlatform()];
  deps.out(`  webkit:    ${webkit}`);

  const config = await deps.readConfig(target ?? '.');
  const pin = configPin(config);
  const state = pinState(pin, deps.root);
  const pinned =
    state === 'system' || state === 'bare'
      ? `pins ${pin}`
      : `pins ${pin} (${FAMILY_NAMES[parseEngineId(pin).engine]})`;
  const problem =
    state === 'foreign' || state === 'missing'
      ? blinkPinProblem(
          pin,
          parseEngineId(pin),
          { os: currentPlatform(), arch: currentArch() },
          false,
        )
      : undefined;
  if (problem !== undefined) {
    deps.err(`  project:   ${pinned}: ${problem}`);
    return 1;
  }
  switch (state) {
    case 'system':
      deps.out('  project:   system web engine (no pin)');
      return 0;
    case 'bare':
      deps.out(`  project:   ${pinned} (bare version, not resolved yet: builds bake \`system\`)`);
      return 0;
    case 'foreign':
      deps.out(`  project:   ${pinned}, built for another os/arch: not used on this machine`);
      return 0;
    case 'installed':
      deps.out(`  project:   ${pinned} [installed ✓]`);
      return 0;
    case 'missing':
      deps.err(`  project:   ${pinned} [NOT installed ✗]: run \`bunmaska engine install ${pin}\``);
      return 1;
  }
};

/** Exits 1 when the project pins an uninstalled engine for this machine, or doctor fails. */
export const runDoctor = async (
  target: string | undefined,
  deps: EngineCommandDeps,
): Promise<number> => {
  try {
    return await doctor(target, deps);
  } catch (error) {
    return failed('doctor', deps, error);
  }
};
