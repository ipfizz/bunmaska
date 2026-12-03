import { resolve } from 'node:path';
import { DEV_RELOAD_COMMAND } from '../main/dev-reload';
import { loadConfig } from './config';
import { type DevDeps, type DevTimers, resolveDevEntry, runDev } from './dev';
import { devClassifier, devProject } from './dev-classify';
import { DEV_STATE_FILE, watchTree } from './dev-watch';
import { err, out } from './io';
import { launchEngineEnv } from './launch';
import type { Command } from './parse-args';
import { buildRenderer } from './renderer-build';

const defaultTimers: DevTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export const defaultDevDeps = (
  cwd: string,
  log: (message: string) => void,
  extraEnv: Readonly<Record<string, string>> = {},
): DevDeps => ({
  spawn: (entry, opts) => {
    // BUNMASKA_DEV turns on the app's stdin reload listener; BUNMASKA_DEV_RESTART
    // shows a respawned window without stealing focus from the editor.
    const proc = Bun.spawn([process.execPath, 'run', entry], {
      cwd,
      env: {
        ...process.env,
        ...extraEnv,
        BUNMASKA_DEV: '1',
        BUNMASKA_DEV_STATE: resolve(cwd, DEV_STATE_FILE),
        ...(opts?.restart ? { BUNMASKA_DEV_RESTART: '1' } : {}),
      },
      stdin: 'pipe',
      stdout: 'inherit',
      stderr: 'inherit',
    });
    return {
      exited: proc.exited,
      kill: (force) => {
        proc.kill(force === true ? 'SIGKILL' : undefined);
      },
      reload: () => {
        try {
          proc.stdin.write(`${DEV_RELOAD_COMMAND}\n`);
          proc.stdin.flush();
        } catch {
          // The child may be mid-exit; a dropped reload is harmless.
        }
      },
    };
  },
  watch: (dir, onChange) => watchTree(dir, onChange, log),
  timers: defaultTimers,
  log,
});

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
  const project = devProject(dir, config, entry, log, err);
  const baseDeps = {
    ...defaultDevDeps(dir, log, launchEngineEnv(config, 'dev')),
    watch: (root: string, onChange: (relPath: string) => void) =>
      watchTree(root, onChange, log, project.ignored),
    classify: devClassifier(project),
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
