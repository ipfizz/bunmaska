import { resolve } from 'node:path';
import { DEV_RELOAD_COMMAND } from '../main/dev-reload';
import { loadConfig } from './config';
import { DEV_DEFAULT_ENTRY, type DevDeps, type DevTimers, runDev } from './dev';
import { devClassifier, devProject } from './dev-classify';
import { DEV_STATE_FILE } from './dev-watch';
import { watchTree, type WatchTreeOptions } from './dev-watch-tree';
import { err, out } from './io';
import { launchEnv } from './launch';
import type { Command } from './parse-args';
import { resolveEntry } from './project';
import { devRendererBuild } from './renderer-build';

const defaultTimers: DevTimers = {
  set: (fn, ms) => setTimeout(fn, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type DefaultDevOptions = {
  readonly log: (message: string) => void;
  /** The engine pin and other variables the app launches with. */
  readonly env: Readonly<Record<string, string>>;
  readonly watch: WatchTreeOptions;
};

export const defaultDevDeps = (cwd: string, options: DefaultDevOptions): DevDeps => ({
  spawn: (entry, opts) => {
    // BUNMASKA_DEV (this pid) turns on the child's stdin reload listener, and only the child's;
    // BUNMASKA_DEV_RESTART shows a respawned window without stealing focus from the editor.
    const proc = Bun.spawn([process.execPath, 'run', entry], {
      cwd,
      env: {
        ...process.env,
        ...options.env,
        BUNMASKA_DEV: String(process.pid),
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
  watch: (dir, onChange) => watchTree(dir, onChange, options.watch),
  timers: defaultTimers,
  log: options.log,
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
  const dir = process.cwd();
  const { config } = await loadConfig(dir);
  const resolved = resolveEntry(command.entry, config, DEV_DEFAULT_ENTRY, dir) ?? {
    entry: DEV_DEFAULT_ENTRY,
    source: 'default',
  };
  const { entry } = resolved;
  const log = (message: string): void => out(`bunmaska dev: ${message}`);
  const warn = (message: string): void => err(`bunmaska dev: ${message}`);
  const project = devProject(dir, config, entry, {
    log,
    warn,
    statePath: resolve(dir, DEV_STATE_FILE),
  });
  // A watcher that cannot recover ends dev: an app left running with dead live reload looks fine.
  let watchStopped: string | undefined;
  let stopForWatch: () => void = () => undefined;
  const watchFailed = new Promise<void>((resolvePromise) => {
    stopForWatch = resolvePromise;
  });
  const onFatal = (message: string): void => {
    watchStopped = message;
    stopForWatch();
  };
  let deps: DevDeps = {
    ...defaultDevDeps(dir, {
      log,
      env: launchEnv('dev', resolved, config),
      watch: { ignored: project.ignored, warn, onFatal },
    }),
    classify: devClassifier(project),
  };
  const renderer = config.renderer;
  if (renderer !== undefined) {
    const build = devRendererBuild(dir, renderer);
    const rebuild = async (): Promise<void> => {
      // A broken renderer edit must never take the dev loop down with it.
      try {
        const result = await build();
        log(`renderer rebuilt (${result.written.join(', ')})`);
      } catch (error) {
        warn(error instanceof Error ? error.message : String(error));
      }
    };
    // Build once up front so the first launch shows current code.
    await rebuild();
    deps = { ...deps, rebuild };
  }
  log(`running ${entry} (Ctrl-C to stop)`);
  await runDev(
    dir,
    entry,
    (stop) => Promise.race([awaitInterrupt(stop), watchFailed.then(stop)]),
    deps,
  );
  if (watchStopped !== undefined) {
    warn(`${watchStopped}, so the app was stopped; run bunmaska dev again.`);
    return 1;
  }
  return 0;
};
