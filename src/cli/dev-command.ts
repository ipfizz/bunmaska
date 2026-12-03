import { relative, resolve, sep } from 'node:path';
import { type BunmaskaConfig, CONFIG_FILE_NAMES, rendererOutDir } from '../common/config-schema';
import { loadConfig } from './config';
import {
  type ChangeAction,
  classifyChange,
  defaultDevDeps,
  devClassifier as projectClassifier,
  resolveDevEntry,
  runDev,
} from './dev';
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

/**
 * The dev loop's classifier: the project graph (renderer.copy sources, the entry's
 * imports), renderer output reloads, and a config edit asks for a dev restart.
 */
export const devClassifier = (
  dir: string,
  config: BunmaskaConfig,
  entry: string,
  log: (message: string) => void,
): ((relPath: string) => ChangeAction) => {
  const renderer = config.renderer;
  const project = projectClassifier(
    dir,
    entry,
    renderer === undefined
      ? undefined
      : { ...renderer, entry: relative(dir, resolve(dir, renderer.entry)) },
  );
  const outDir = renderer === undefined ? undefined : resolve(dir, rendererOutDir(renderer)) + sep;
  return (relPath) => {
    if (CONFIG_FILE_NAMES.includes(relPath)) {
      log(`${relPath} changed; restart bunmaska dev to apply it.`);
      return 'ignore';
    }
    // Output writes must reload, not rebuild again: an outDir may sit inside the renderer dir.
    if (outDir !== undefined && resolve(dir, relPath).startsWith(outDir)) {
      return classifyChange(relPath);
    }
    return project(relPath);
  };
};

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
    classify: devClassifier(dir, config, entry, log),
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
