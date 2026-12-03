import { type BuildOptions, parseBuild } from './parse-build';

export { type BuildOptions, type BuildTarget, resolveTarget } from './parse-build';

export type EngineSubcommand =
  | { readonly action: 'list' }
  | { readonly action: 'available' }
  | { readonly action: 'which'; readonly target?: string }
  | { readonly action: 'install'; readonly source: string }
  | { readonly action: 'use'; readonly id: string; readonly for?: string }
  | { readonly action: 'prune'; readonly dryRun: boolean; readonly force: boolean }
  | { readonly action: 'verify'; readonly id: string };

export type Command =
  | { readonly kind: 'help' }
  | { readonly kind: 'version' }
  | { readonly kind: 'init'; readonly dir: string; readonly name?: string; readonly id?: string }
  | { readonly kind: 'dev'; readonly entry?: string }
  | { readonly kind: 'run'; readonly entry: string; readonly args: readonly string[] }
  | { readonly kind: 'build'; readonly entry?: string; readonly options: BuildOptions }
  | { readonly kind: 'engine'; readonly sub: EngineSubcommand }
  | { readonly kind: 'keygen'; readonly out?: string }
  | { readonly kind: 'doctor'; readonly target?: string }
  | { readonly kind: 'error'; readonly message: string };

/** The error for the first flag-like or past-`max` argument of a positional-only command. */
const unexpected = (command: string, args: readonly string[], max: number): Command | undefined => {
  const bad = args.find((arg, i) => i >= max || arg.startsWith('-'));
  return bad === undefined
    ? undefined
    : { kind: 'error', message: `bunmaska ${command}: unexpected argument ${bad}` };
};

/** `init [dir]` scaffolds into dir; `init <name> <dir>` also names the app. */
const parseInit = (args: readonly string[]): Command => {
  const at = args.indexOf('--id');
  const id = at === -1 ? undefined : args[at + 1];
  if (at !== -1 && id === undefined) {
    return { kind: 'error', message: 'bunmaska init: --id requires a bundle id' };
  }
  const rest = at === -1 ? args : [...args.slice(0, at), ...args.slice(at + 2)];
  const error = unexpected('init', rest, 2);
  if (error !== undefined) {
    return error;
  }
  const [first, second] = rest;
  const named = first !== undefined && second !== undefined;
  return {
    kind: 'init',
    dir: (named ? second : first) ?? '.',
    ...(named ? { name: first } : {}),
    ...(id !== undefined ? { id } : {}),
  };
};

const parseDev = (rest: readonly string[]): Command => {
  const [entry] = rest;
  return (
    unexpected('dev', rest, 1) ?? (entry === undefined ? { kind: 'dev' } : { kind: 'dev', entry })
  );
};

const parseRun = (rest: readonly string[]): Command => {
  const [entry, ...args] = rest;
  if (entry === undefined) {
    return { kind: 'error', message: 'bunmaska run: missing <entry.ts>' };
  }
  return { kind: 'run', entry, args };
};

const parseKeygen = (rest: readonly string[]): Command => {
  let outDir: string | undefined;
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (token === undefined) {
      continue;
    }
    if (token === '--out') {
      const value = rest[i + 1];
      if (value === undefined) {
        return { kind: 'error', message: 'bunmaska keygen: --out requires a directory' };
      }
      outDir = value;
      i += 1;
      continue;
    }
    return { kind: 'error', message: `bunmaska keygen: unexpected argument ${token}` };
  }
  return outDir === undefined ? { kind: 'keygen' } : { kind: 'keygen', out: outDir };
};

const parseEngine = (rest: readonly string[]): Command => {
  const [action, ...args] = rest;
  if (action === undefined) {
    return { kind: 'error', message: 'bunmaska engine: missing subcommand' };
  }
  const positional = (max: number): Command | undefined =>
    unexpected(`engine ${action}`, args, max);
  switch (action) {
    case 'list':
      return positional(0) ?? { kind: 'engine', sub: { action: 'list' } };
    case 'available':
      return positional(0) ?? { kind: 'engine', sub: { action: 'available' } };
    case 'which': {
      const target = args[0];
      return (
        positional(1) ?? {
          kind: 'engine',
          sub: target === undefined ? { action: 'which' } : { action: 'which', target },
        }
      );
    }
    case 'install': {
      const source = args[0];
      if (source === undefined) {
        return { kind: 'error', message: 'bunmaska engine install: missing <id|path|url>' };
      }
      return positional(1) ?? { kind: 'engine', sub: { action: 'install', source } };
    }
    case 'use': {
      const id = args[0];
      if (id === undefined) {
        return { kind: 'error', message: 'bunmaska engine use: missing <engine-id>' };
      }
      if (id.startsWith('-')) {
        return { kind: 'error', message: `bunmaska engine use: unexpected argument ${id}` };
      }
      let forDir: string | undefined;
      for (let i = 1; i < args.length; i += 1) {
        const token = args[i];
        if (token === '--for') {
          const value = args[i + 1];
          if (value === undefined) {
            return { kind: 'error', message: 'bunmaska engine use: --for requires a directory' };
          }
          forDir = value;
          i += 1;
          continue;
        }
        return { kind: 'error', message: `bunmaska engine use: unexpected argument ${token}` };
      }
      return {
        kind: 'engine',
        sub: forDir === undefined ? { action: 'use', id } : { action: 'use', id, for: forDir },
      };
    }
    case 'prune': {
      // A typo such as --dryrun must not fall through to a real prune.
      const bad = args.find((arg) => arg !== '--dry-run' && arg !== '--force');
      if (bad !== undefined) {
        return { kind: 'error', message: `bunmaska engine prune: unexpected argument ${bad}` };
      }
      return {
        kind: 'engine',
        sub: {
          action: 'prune',
          dryRun: args.includes('--dry-run'),
          force: args.includes('--force'),
        },
      };
    }
    case 'verify': {
      const id = args[0];
      if (id === undefined) {
        return { kind: 'error', message: 'bunmaska engine verify: missing <engine-id>' };
      }
      return positional(1) ?? { kind: 'engine', sub: { action: 'verify', id } };
    }
    default:
      return { kind: 'error', message: `bunmaska engine: unknown subcommand '${action}'` };
  }
};

/** `bunmaska .` or `bunmaska main.js`, as `electron .`: a path where a command goes runs it. */
const isPathLike = (arg: string): boolean => /^\.\.?$|[\\/]|\.[cm]?[jt]sx?$/i.test(arg);

/** Parse the argv tail (no bun/script prefix) into a {@link Command}. Never throws. */
export const parseArgs = (argv: readonly string[]): Command => {
  const [head, ...rest] = argv;
  if (head === undefined || head === '--help' || head === '-h' || head === 'help') {
    return { kind: 'help' };
  }
  if (head === '--version' || head === '-v') {
    return { kind: 'version' };
  }
  // `bunmaska build --help` prints the usage instead of "unknown flag"; the
  // arguments after a run entry belong to the app.
  const own = head === 'run' ? rest.slice(0, 1) : isPathLike(head) ? [] : rest;
  if (own.includes('--help') || own.includes('-h')) {
    return { kind: 'help' };
  }
  if (head === 'init') {
    return parseInit(rest);
  }
  if (head === 'dev') {
    return parseDev(rest);
  }
  if (head === 'run') {
    return parseRun(rest);
  }
  if (head === 'build') {
    return parseBuild(rest);
  }
  if (head === 'engine') {
    return parseEngine(rest);
  }
  if (head === 'keygen') {
    return parseKeygen(rest);
  }
  if (head === 'doctor') {
    const target = rest[0];
    return (
      unexpected('doctor', rest, 1) ??
      (target === undefined ? { kind: 'doctor' } : { kind: 'doctor', target })
    );
  }
  if (isPathLike(head)) {
    return { kind: 'run', entry: head, args: rest };
  }
  return { kind: 'error', message: `bunmaska: unknown command '${head}'` };
};
