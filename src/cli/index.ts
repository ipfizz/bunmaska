#!/usr/bin/env bun

import { basename, join } from 'node:path';
import { bunmaskaHome, enginesPath } from '../common/engine-store';
import { slugifyName } from '../common/manifest';
import { BUNMASKA_VERSION, bunVersionProblem } from '../common/version';
import { type DispatchDeps, runBuild } from './build-command';
import { loadConfig } from './config';
import { runDevCommand } from './dev-command';
import { runEngine } from './engine-command';
import { runDoctor } from './engine-doctor';
import { runInit } from './init';
import { err, out } from './io';
import { runKeygen } from './keygen';
import { launchEnv } from './launch';
import { type Command, parseArgs } from './parse-args';
import { entryOf, readAppPackage } from './project';
import { runApp } from './run';
import { USAGE } from './usage';

export type { DispatchDeps } from './build-command';

const runInitCommand = (command: Extract<Command, { kind: 'init' }>): number => {
  const result = runInit(command.dir, {
    ...(command.name !== undefined ? { name: command.name } : {}),
    ...(command.id !== undefined ? { id: command.id } : {}),
  });
  out(`Scaffolded ${result.name} in ${result.dir}`);
  for (const path of result.written) {
    out(`  create ${path}`);
  }
  out('');
  out('Next steps:');
  if (command.dir !== '.') {
    out(`  cd ${command.dir}`);
  }
  out('  bun install');
  out('  bun run dev');
  return 0;
};

const engineCommandDeps = (): Parameters<typeof runEngine>[1] => ({
  root: enginesPath(),
  out,
  err,
  readConfig: async (target) => (await loadConfig(target)).config,
});

const runCommand = async (command: Command, deps: DispatchDeps): Promise<number> => {
  switch (command.kind) {
    case 'help':
      out(USAGE);
      return 0;
    case 'version':
      out(BUNMASKA_VERSION);
      return 0;
    case 'init':
      return runInitCommand(command);
    case 'dev':
      return await runDevCommand(command);
    case 'run': {
      const { config } = await loadConfig(process.cwd());
      const entry = entryOf(command.entry);
      const extraEnv = launchEnv('run', { entry, source: 'argument' }, config);
      return await (deps.runApp ?? runApp)(entry, command.args, { extraEnv });
    }
    case 'build':
      return await runBuild(command, deps);
    case 'engine':
      return await runEngine(command.sub, engineCommandDeps());
    case 'keygen': {
      if (command.out !== undefined) {
        return runKeygen(command.out, { out, err });
      }
      // A key written into the project is one `git add -A` from public: keep it per user.
      const project = readAppPackage()['name'];
      const slug = slugifyName(typeof project === 'string' ? project : basename(process.cwd()));
      return runKeygen(process.cwd(), { out, err }, join(bunmaskaHome(), 'keys', slug));
    }
    case 'doctor':
      return await runDoctor(command.target, engineCommandDeps());
    case 'error':
      err(command.message);
      err('');
      err(USAGE);
      return 1;
  }
};

/** Run a parsed {@link Command} to its exit code; any failure prints as one stderr line. */
export const dispatch = async (command: Command, deps: DispatchDeps = {}): Promise<number> => {
  try {
    return await runCommand(command, deps);
  } catch (error) {
    err(error instanceof Error ? error.message : String(error));
    return 1;
  }
};

const main = async (): Promise<void> => {
  const tooOldBun = bunVersionProblem();
  if (tooOldBun !== undefined) {
    err(tooOldBun);
    process.exit(1);
  }
  const command = parseArgs(process.argv.slice(2));
  process.exit(await dispatch(command));
};

// Only auto-run when invoked as the CLI entry, never on import (e.g. in tests).
if (import.meta.main) {
  await main();
}
