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

/** Single-quote a string for /bin/sh; embedded quotes become `'\''`. */
export const shQuote = (value: string): string => `'${value.replaceAll("'", `'\\''`)}'`;

export type ShInstallSpec = {
  readonly pid: number;
  readonly tarPath: string;
  readonly installRoot: string;
  /** Top-level directory name the tar extracts to (see {@link stagedBundleDirName}). */
  readonly bundleDirName: string;
  /** `open <root>` on macOS; the AppDir binary path on Linux. */
  readonly relaunchArgv: readonly string[];
};

/** The helper's sibling dirs, named for the quitting app's pid so two helpers never share one. */
export const swapDirs = (installRoot: string, pid: number) => ({
  staging: `${installRoot}.update-staging-${pid}`,
  old: `${installRoot}.update-old-${pid}`,
});

/** Generate the POSIX helper: wait for the pid, extract, rename-swap, relaunch. */
export const buildShInstallScript = (spec: ShInstallSpec): string => {
  const dirs = swapDirs(spec.installRoot, spec.pid);
  const root = shQuote(spec.installRoot);
  const staging = shQuote(dirs.staging);
  const old = shQuote(dirs.old);
  const fresh = shQuote(`${dirs.staging}/${spec.bundleDirName}`);
  const tar = shQuote(spec.tarPath);
  const relaunch = spec.relaunchArgv.map(shQuote).join(' ');
  return [
    '#!/bin/sh',
    '# bunmaska auto-update helper: waits for the app to exit, swaps, relaunches.',
    // Every failure relaunches the old app and drops the staged tar: the next launch fetches anew.
    `fail() { rm -rf ${staging}; rm -f ${tar}; ${relaunch} & rm -f -- "$0"; exit 1; }`,
    `while kill -0 ${spec.pid} 2>/dev/null; do sleep 0.5; done`,
    `rm -rf ${staging} ${old}`,
    `mkdir -p ${staging} || fail`,
    // A failed extract only dirties the staging dir; the installed app is untouched.
    `tar -xf ${tar} -C ${staging} || fail`,
    `[ -d ${fresh} ] || fail`,
    // The swap is two renames; a failed second rename rolls the first back.
    `mv ${root} ${old} || fail`,
    `mv ${fresh} ${root} || { mv ${old} ${root}; fail; }`,
    `rm -rf ${old} ${staging}`,
    `rm -f ${tar}`,
    `${relaunch} &`,
    'rm -f -- "$0"',
    '',
  ].join('\n');
};

export type CmdInstallSpec = {
  readonly pid: number;
  readonly tarPath: string;
  readonly installRoot: string;
  readonly bundleDirName: string;
  readonly exeName: string;
};

/** Generate the Windows cmd helper with the same wait-swap-start shape. */
export const buildCmdInstallScript = (spec: CmdInstallSpec): string => {
  const staging = `${spec.installRoot}.update-staging`;
  const old = `${spec.installRoot}.update-old`;
  const start = `start "" "${spec.installRoot}\\${spec.exeName}"`;
  return [
    '@echo off',
    'rem bunmaska auto-update helper: waits for the app to exit, swaps, relaunches.',
    ':wait',
    `tasklist /FI "PID eq ${spec.pid}" | find "${spec.pid}" >nul`,
    // timeout.exe exits at once when stdin is redirected (the helper's is), spinning this loop.
    'if not errorlevel 1 (ping -n 2 127.0.0.1 >nul & goto wait)',
    `if exist "${old}" rmdir /s /q "${old}"`,
    `if exist "${staging}" rmdir /s /q "${staging}"`,
    `mkdir "${staging}" || goto fail`,
    'rem extract from cwd, not tar -C: Windows bsdtar mangles backslash -C paths',
    `cd /d "${staging}" || goto fail`,
    // System bsdtar by full path: a Git-for-Windows GNU tar on PATH reads C:\ as a remote host.
    `"%SystemRoot%\\System32\\tar.exe" -xf "${spec.tarPath}" || goto fail`,
    'cd /d "%TEMP%"',
    `if not exist "${staging}\\${spec.bundleDirName}" goto fail`,
    `move "${spec.installRoot}" "${old}" || goto fail`,
    `move "${staging}\\${spec.bundleDirName}" "${spec.installRoot}" || (move "${old}" "${spec.installRoot}" & goto fail)`,
    `rmdir /s /q "${old}"`,
    `rmdir /s /q "${staging}"`,
    `del /q "${spec.tarPath}"`,
    start,
    '(goto) 2>nul & del "%~f0"',
    ':fail',
    'cd /d "%TEMP%"',
    `if exist "${staging}" rmdir /s /q "${staging}"`,
    start,
    'exit /b 1',
    '',
  ].join('\r\n');
};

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

export type InstallerDeps = {
  readonly execPath: () => string;
  readonly os: () => ArtifactOs;
  readonly pid: () => number;
  readonly writeScript: (path: string, text: string) => void;
  readonly spawnDetached: (argv: readonly string[]) => void;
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
    const scriptPath = join(dirname(staged.tarPath), 'install.cmd');
    deps.writeScript(
      scriptPath,
      buildCmdInstallScript({
        pid,
        tarPath: staged.tarPath,
        installRoot,
        bundleDirName,
        exeName: basename(execPath),
      }),
    );
    deps.spawnDetached(['cmd.exe', '/c', scriptPath]);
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
export const spawnDetachedScript = (argv: readonly string[]): void => {
  Bun.spawn([...argv], { stdio: ['ignore', 'ignore', 'ignore'], detached: true }).unref();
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
