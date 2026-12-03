import { loadConfig } from './config';
import { defaultDevDeps, resolveDevEntry, runDev } from './dev';
import { devClassifier, devProject } from './dev-classify';
import { err, out } from './io';
import { launchEngineEnv } from './launch';
import type { Command } from './parse-args';
import { buildRenderer } from './renderer-build';

/** Block until SIGINT/SIGTERM, then run `stop` and resolve. */
const awaitInterrupt = (stop: () => void): Promise<void> =>
  new Promise<void>((resolvePromise) => {
    const onSignal = (): void => {
      stop();
      resolvePromise();
    };
    process.once('SIGINT', onSignal);
    process.once('SIGTERM', onSignal);
  });

export const runDevCommand = async (
  command: Extract<Command, { kind: 'dev' }>,
): Promise<number> => {
  const { config } = await loadConfig(process.cwd());
  const entry = resolveDevEntry(config, command.entry);
  const renderer = config.renderer;
  const dir = process.cwd();
  const log = (message: string): void => out(message);
  const baseDeps = {
    ...defaultDevDeps(dir, log, launchEngineEnv(config, 'dev')),
    classify: devClassifier(devProject(dir, config, entry, log)),
  };
  let deps = baseDeps;
  if (renderer !== undefined) {
    const rendererConfig = renderer;
    const rebuild = async (): Promise<void> => {
      // A broken renderer edit must never take the dev loop down with it.
      try {
        const result = await buildRenderer(dir, rendererConfig, 'development');
        log(`renderer rebuilt (${result.written.join(', ')})`);
      } catch (error) {
        err(error instanceof Error ? error.message : String(error));
      }
    };
    // Build once up front so the first launch shows current code.
    await rebuild();
    deps = { ...baseDeps, rebuild };
  }
  out(`bunmaska dev: running ${entry} (Ctrl-C to stop)`);
  await runDev(dir, entry, awaitInterrupt, deps);
  return 0;
};
