import { readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, resolve, sep } from 'node:path';
import { currentPlatform, type Platform } from '../../common/platform';
import { findManifest, type Manifest, type ManifestReader, readManifest } from './app-metadata';
import { normalizeLocale, parsePreferredLanguages } from './app-locale';

export type EnvironmentDeps = {
  readonly platform: Platform;
  readonly home: string;
  readonly temp: string;
  readonly execPath: string;
  /** The entry script (`Bun.main`), or `''` if none. */
  readonly mainScript: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** The raw `Intl` locale tag. */
  readonly locale: string;
  readonly readFile: ManifestReader;
  readonly exit: (code: number) => void;
  /** Spawns the app again once this process exits (`app.relaunch`). */
  readonly relaunch: (execPath: string, args: string[]) => void;
};

export type AppEnvironment = {
  readonly platform: Platform;
  readonly home: string;
  readonly temp: string;
  readonly execPath: string;
  readonly appPath: string;
  /** `process.env`, plus the Linux `user-dirs.dirs` entries. */
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly manifest: Manifest | undefined;
  /** Normalized BCP-47 locale (`''` if unknown). */
  readonly locale: string;
  readonly preferredLanguages: string[];
  readonly isPackaged: boolean;
  readonly exit: (code: number) => void;
  readonly relaunch: (execPath: string, args: string[]) => void;
};

/** A `bun build --compile` binary runs its entry from Bun's embedded filesystem. */
const COMPILED_ENTRY = /^(?:\/\$bunfs\/|[A-Za-z]:[\\/]~BUN[\\/])/;

/** Whether `mainScript` (`Bun.main`) is a compiled app's entry, not a script run by the Bun CLI. */
export const isCompiledEntry = (mainScript: string): boolean => COMPILED_ENTRY.test(mainScript);

/** The embedded folder a compiled entry runs from: its `import.meta.dir`. */
const EMBEDDED_ROOT = /^(?:\/\$bunfs\/root|[A-Za-z]:[\\/]~BUN[\\/]root)(?=[\\/]|$)/;

/** Defined by `bunmaska build` (`sourceDirDefine`): the entry's folder on the build machine. */
declare const BUNMASKA_SOURCE_DIR: string | undefined;

/** Bun inlines a compiled module's `__dirname` as this build-machine path, not a runtime one. */
const BUILD_SOURCE_DIR = typeof BUNMASKA_SOURCE_DIR === 'string' ? BUNMASKA_SOURCE_DIR : undefined;

/**
 * Electron's rule for a `loadFile` or preload path: a relative one resolves against the app's
 * root. A compiled app's own paths (embedded, or its build-time `__dirname`) map onto the copy
 * the build shipped beside it; one outside the entry's folder never shipped and stays as is.
 */
export const resolveAppFile = (
  path: string,
  appPath: string,
  sourceDir = BUILD_SOURCE_DIR,
): string => {
  const embedded = EMBEDDED_ROOT.exec(path);
  if (embedded !== null) {
    return join(appPath, ...path.slice(embedded[0].length).split(/[\\/]/));
  }
  if (sourceDir !== undefined && isAbsolute(path)) {
    const inside = relative(sourceDir, path);
    if (inside !== '..' && !inside.startsWith(`..${sep}`) && !isAbsolute(inside)) {
      return join(appPath, inside);
    }
  }
  return resolve(appPath, path);
};

/** Electron's packaged argv, `[exe, ...args]`, from a compiled binary's `[bun, entry, ...args]`. */
export const electronArgv = (argv: readonly string[], execPath: string): string[] =>
  COMPILED_ENTRY.test(argv[1] ?? '') ? [execPath, ...argv.slice(2)] : [...argv];

/** `$LANGUAGE`/`$LANG` only on Linux: macOS and Windows `Intl` follow the system, not the env. */
const computePreferredLanguages = (deps: EnvironmentDeps, normalizedLocale: string): string[] => {
  const fromEnv = deps.platform === 'linux' ? parsePreferredLanguages(deps.env) : [];
  if (fromEnv.length > 0) {
    return fromEnv;
  }
  return normalizedLocale.length > 0 ? [normalizedLocale] : [];
};

/** Where the build ships a compiled app's files: a `.app`'s Resources, else beside the binary. */
const shippedFilesDir = (execPath: string): string => {
  const exeDir = dirname(execPath);
  const contents = dirname(exeDir);
  return basename(exeDir) === 'MacOS' && basename(contents) === 'Contents'
    ? join(contents, 'Resources')
    : exeDir;
};

const locateApp = (deps: EnvironmentDeps): { dir: string; manifest: Manifest | undefined } => {
  if (COMPILED_ENTRY.test(deps.mainScript)) {
    // Walking above it would adopt whatever package.json the install location sits under.
    const dir = shippedFilesDir(deps.execPath);
    return { dir, manifest: readManifest(dir, deps.readFile) };
  }
  const startDir = deps.mainScript.length > 0 ? dirname(deps.mainScript) : deps.cwd;
  const found = findManifest(startDir, deps.readFile);
  return { dir: found?.dir ?? deps.cwd, manifest: found?.manifest };
};

/** The absolute `XDG_<NAME>_DIR` entries of xdg-user-dirs' `user-dirs.dirs`, `$HOME` expanded. */
const readUserDirs = (deps: EnvironmentDeps): Record<string, string> => {
  const configHome = deps.env['XDG_CONFIG_HOME'] || posix.join(deps.home, '.config');
  const text = deps.readFile(posix.join(configHome, 'user-dirs.dirs')) ?? '';
  const dirs: Record<string, string> = {};
  for (const [, key = '', value = ''] of text.matchAll(/^[ \t]*(XDG_\w+_DIR)="([^"]*)"/gm)) {
    const dir = value.replace(/^\$HOME(?=\/|$)/, deps.home);
    if (dir.startsWith('/')) {
      dirs[key] = dir;
    }
  }
  return dirs;
};

export const buildAppEnvironment = (deps: EnvironmentDeps): AppEnvironment => {
  const app = locateApp(deps);
  const locale = normalizeLocale(deps.locale);
  return {
    platform: deps.platform,
    home: deps.home,
    temp: deps.temp,
    execPath: deps.execPath,
    appPath: app.dir,
    // Desktop sessions keep the localized user folders in the file, not the environment.
    env: deps.platform === 'linux' ? { ...readUserDirs(deps), ...deps.env } : deps.env,
    manifest: app.manifest,
    locale,
    preferredLanguages: computePreferredLanguages(deps, locale),
    isPackaged: COMPILED_ENTRY.test(deps.mainScript),
    exit: deps.exit,
    relaunch: deps.relaunch,
  };
};

const safeRead: ManifestReader = (path) => {
  try {
    return readFileSync(path, 'utf8');
  } catch {
    return undefined;
  }
};

export const defaultAppEnvironment = (): AppEnvironment =>
  buildAppEnvironment({
    platform: currentPlatform(),
    home: homedir(),
    temp: tmpdir(),
    execPath: process.execPath,
    // Not argv[1]: bootstrap drops a packaged app's embedded entry from argv.
    mainScript: Bun.main,
    cwd: process.cwd(),
    env: process.env,
    locale: new Intl.DateTimeFormat().resolvedOptions().locale,
    readFile: safeRead,
    exit: (code) => process.exit(code),
    relaunch: (execPath, args) => {
      // Prepended: the Windows backend's exit listener TerminateProcess-es (D043).
      process.prependOnceListener('exit', () => {
        try {
          Bun.spawn({ cmd: [execPath, ...args], stdio: ['ignore', 'ignore', 'ignore'] }).unref();
        } catch {
          // Best-effort: a failed relaunch must not crash the exiting process.
        }
      });
    },
  });
