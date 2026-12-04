/**
 * The default `quitAndInstall`: a detached helper extracts into a sibling of the install
 * root and rename-swaps it in, so a half-finished extract can never brick the installed app.
 */

import { accessSync, chmodSync, constants, mkdirSync, rmdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { ArtifactOs } from '../../common/manifest';
import { currentPlatform } from '../../common/platform';
import { app } from './app';
import type { StagedUpdate } from './update-feed';
import {
  buildShInstallScript,
  WINDOWS_INSTALL_SCRIPT,
  windowsHelperArgv,
  windowsHelperEnv,
} from './update-helper-scripts';

/** The bundle root around `execPath`, or `undefined` (e.g. `bun main.ts`): never swap a guessed dir. */
export const deriveInstallRoot = (execPath: string, os: ArtifactOs): string | undefined => {
  if (os === 'macos') {
    // build-macos layout: <Name>.app/Contents/MacOS/<Name>
    const macosDir = dirname(execPath);
    const contentsDir = dirname(macosDir);
    const appDir = dirname(contentsDir);
    if (
      basename(macosDir) !== 'MacOS' ||
      basename(contentsDir) !== 'Contents' ||
      !basename(appDir).endsWith('.app')
    ) {
      return undefined;
    }
    return appDir;
  }
  if (os === 'linux') {
    // build-linux layout: <AppDir>/usr/lib/<slug>/<slug>; a system (.deb) install
    // would derive the filesystem root, which is never a swappable AppDir.
    const slugDir = dirname(execPath);
    const libDir = dirname(slugDir);
    const usrDir = dirname(libDir);
    const rootDir = dirname(usrDir);
    if (
      basename(slugDir) !== basename(execPath) ||
      basename(libDir) !== 'lib' ||
      basename(usrDir) !== 'usr' ||
      dirname(rootDir) === rootDir
    ) {
      return undefined;
    }
    return rootDir;
  }
  // build-windows layout: <Name>/<Name>.exe. Anything else (bun.exe in its
  // toolchain dir, a drive root) would get moved aside and deleted by the swap.
  const rootDir = dirname(execPath);
  const exeStem = basename(execPath).replace(/\.exe$/i, '');
  if (
    dirname(rootDir) === rootDir ||
    /^(bun|node)$/i.test(exeStem) ||
    exeStem.toLowerCase() !== basename(rootDir).toLowerCase()
  ) {
    return undefined;
  }
  return rootDir;
};

/** Top-level dir inside the update tar; mirrors `bunmaska build`'s bundle names. */
export const stagedBundleDirName = (name: string, os: ArtifactOs): string =>
  os === 'macos' ? `${name}.app` : name;

/**
 * Throws unless the helper's renames can work at `installRoot`: a read-only volume (a mounted DMG,
 * App Translocation) or a folder this user may not write (Program Files, a root-owned /opt) fails
 * here, before the app quits, instead of after it, which looped quit, relaunch, re-download.
 */
export const assertSwappable = (installRoot: string, probeDir: string): void => {
  try {
    accessSync(installRoot, constants.W_OK);
    mkdirSync(probeDir);
    rmdirSync(probeDir);
  } catch (cause) {
    const reason = (cause as NodeJS.ErrnoException).code ?? String(cause);
    throw new Error(
      `autoUpdater: cannot replace ${installRoot} (${reason}); move the app to a folder you can write to and start it from there`,
      { cause },
    );
  }
};

const probeDirFor = (installRoot: string, pid: number): string =>
  `${installRoot}.update-probe-${pid}`;

/** {@link assertSwappable} for this process; a dev run has no installed bundle to check. */
export const assertInstallable = (): void => {
  const installRoot = deriveInstallRoot(process.execPath, currentPlatform());
  if (installRoot !== undefined) {
    assertSwappable(installRoot, probeDirFor(installRoot, process.pid));
  }
};

export type SpawnOptions = {
  readonly cwd?: string;
  /** Added to the app's own environment. */
  readonly env?: Readonly<Record<string, string>>;
};

export type InstallerDeps = {
  readonly execPath: () => string;
  readonly os: () => ArtifactOs;
  readonly pid: () => number;
  readonly writeScript: (path: string, text: string) => void;
  readonly spawnDetached: (argv: readonly string[], options?: SpawnOptions) => void;
  readonly quit: () => void;
  readonly assertSwappable: (installRoot: string, probeDir: string) => void;
};

/** Writes and spawns the helper, then quits; throws, without quitting, when it cannot swap. */
export const installStagedUpdate = (staged: StagedUpdate, deps: InstallerDeps): void => {
  const os = deps.os();
  const execPath = deps.execPath();
  const installRoot = deriveInstallRoot(execPath, os);
  if (installRoot === undefined) {
    throw new Error(
      `autoUpdater.quitAndInstall: ${execPath} is not an installed ${os} bundle; ` +
        `refusing to swap (staged tar left at ${staged.tarPath})`,
    );
  }
  const pid = deps.pid();
  deps.assertSwappable(installRoot, probeDirFor(installRoot, pid));
  const bundleDirName = stagedBundleDirName(staged.manifest.name, os);
  if (os === 'windows') {
    const stageDir = dirname(staged.tarPath);
    deps.writeScript(join(stageDir, 'install.cmd'), WINDOWS_INSTALL_SCRIPT);
    // Its cwd is the stage dir: started inside the install root, it could never rename it.
    deps.spawnDetached(windowsHelperArgv(), {
      cwd: stageDir,
      env: windowsHelperEnv({
        pid,
        tarPath: staged.tarPath,
        installRoot,
        bundleDirName,
        exeName: basename(execPath),
      }),
    });
  } else {
    const scriptPath = join(dirname(staged.tarPath), 'install.sh');
    const relaunchArgv = os === 'macos' ? ['open', installRoot] : [execPath];
    deps.writeScript(
      scriptPath,
      buildShInstallScript({
        pid,
        tarPath: staged.tarPath,
        installRoot,
        bundleDirName,
        relaunchArgv,
      }),
    );
    deps.spawnDetached(['/bin/sh', scriptPath]);
  }
  deps.quit();
};

/**
 * Must be `detached`: on Windows a non-detached child sits in the app's
 * kill-on-close job and dies with it (D043's TerminateProcess exit), so the swap
 * never runs; on POSIX it gets its own session. `unref` keeps quit from waiting.
 */
export const spawnDetachedScript = (argv: readonly string[], options: SpawnOptions = {}): void => {
  Bun.spawn([...argv], {
    stdio: ['ignore', 'ignore', 'ignore'],
    detached: true,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: { ...process.env, ...options.env } }),
  }).unref();
};

/**
 * One helper per process: after a vetoed quit a later call (a periodic check, a second click)
 * only asks to quit again. A second helper would swap the same install root as the first.
 */
export const installOnce = (
  install: (staged: StagedUpdate) => void,
  quit: () => void,
): ((staged: StagedUpdate) => void) => {
  let spawned = false;
  return (staged) => {
    if (spawned) {
      quit();
      return;
    }
    install(staged);
    spawned = true;
  };
};

/** The production default installer behind `autoUpdater.quitAndInstall`. */
export const defaultInstall = installOnce(
  (staged) =>
    installStagedUpdate(staged, {
      execPath: () => process.execPath,
      os: currentPlatform,
      pid: () => process.pid,
      writeScript: (path, text) => {
        writeFileSync(path, text);
        chmodSync(path, 0o755);
      },
      spawnDetached: spawnDetachedScript,
      quit: () => app.quit(),
      assertSwappable,
    }),
  () => app.quit(),
);
