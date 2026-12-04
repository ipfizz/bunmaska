// The detached helpers behind the default quitAndInstall (update-installer.ts): wait for the app
// to exit, extract into a sibling of the install root, rename-swap it in, relaunch.

import { win32 } from 'node:path';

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

export type WindowsInstallSpec = {
  readonly pid: number;
  readonly tarPath: string;
  readonly installRoot: string;
  readonly bundleDirName: string;
  readonly exeName: string;
};

/** Retries a rename for about 10 s: antivirus may still hold a file just written or closed. */
const retryMove = (from: string, to: string, onSuccess: string): string[] => [
  'for /l %%i in (1,1,10) do (',
  `  move "${from}" "${to}" >nul 2>nul && goto ${onSuccess}`,
  '  %SYS%\\PING.EXE -n 2 127.0.0.1 >nul',
  ')',
];

/**
 * The Windows helper. It names every path by an environment variable, which cmd reads as UTF-16
 * and expands once: a path written into the script would be read in the OEM code page (breaking
 * any non-ASCII user or app name) and %-expanded. System tools run by full path, never from PATH.
 */
export const WINDOWS_INSTALL_SCRIPT = [
  '@echo off',
  'rem bunmaska auto-update helper: waits for the app to exit, swaps, relaunches.',
  'setlocal',
  'set "SYS=%SystemRoot%\\System32"',
  ':wait',
  '%SYS%\\tasklist.exe /FI "PID eq %BUNMASKA_UPDATE_PID%" /NH | %SYS%\\find.exe "%BUNMASKA_UPDATE_PID%" >nul',
  // timeout.exe exits at once when stdin is redirected (the helper's is), spinning this loop.
  'if not errorlevel 1 (%SYS%\\PING.EXE -n 2 127.0.0.1 >nul & goto wait)',
  'if exist "%BUNMASKA_UPDATE_STAGING%" rmdir /s /q "%BUNMASKA_UPDATE_STAGING%"',
  'if exist "%BUNMASKA_UPDATE_OLD%" rmdir /s /q "%BUNMASKA_UPDATE_OLD%"',
  'mkdir "%BUNMASKA_UPDATE_STAGING%" || goto fail',
  'move "%BUNMASKA_UPDATE_TAR%" "%BUNMASKA_UPDATE_STAGING%\\update.tar" >nul || goto fail',
  // tar gets a relative ASCII name from inside the staging dir: its narrow argv would mangle a
  // non-ASCII path, `-C` with backslashes is mangled too, and a GNU tar from PATH reads C: as a host.
  'cd /d "%BUNMASKA_UPDATE_STAGING%" || goto fail',
  '%SYS%\\tar.exe -xf update.tar || goto fail',
  // A process's current dir cannot be renamed or deleted, so leave the staging dir first.
  'cd /d "%~dp0"',
  'if not exist "%BUNMASKA_UPDATE_STAGING%\\%BUNMASKA_UPDATE_BUNDLE%\\" goto fail',
  ...retryMove('%BUNMASKA_UPDATE_ROOT%', '%BUNMASKA_UPDATE_OLD%', 'moved_out'),
  'goto fail',
  ':moved_out',
  ...retryMove(
    '%BUNMASKA_UPDATE_STAGING%\\%BUNMASKA_UPDATE_BUNDLE%',
    '%BUNMASKA_UPDATE_ROOT%',
    'moved_in',
  ),
  // The second rename failed: roll the first one back.
  ...retryMove('%BUNMASKA_UPDATE_OLD%', '%BUNMASKA_UPDATE_ROOT%', 'fail'),
  'goto fail',
  ':moved_in',
  'rmdir /s /q "%BUNMASKA_UPDATE_OLD%"',
  'rmdir /s /q "%BUNMASKA_UPDATE_STAGING%"',
  'start "" /d "%BUNMASKA_UPDATE_ROOT%" "%BUNMASKA_UPDATE_ROOT%\\%BUNMASKA_UPDATE_EXE%"',
  '(goto) 2>nul & del "%~f0"',
  // Every failure relaunches the old app and drops the staged tar: the next launch fetches anew.
  ':fail',
  'cd /d "%~dp0"',
  'if exist "%BUNMASKA_UPDATE_STAGING%" rmdir /s /q "%BUNMASKA_UPDATE_STAGING%"',
  'if exist "%BUNMASKA_UPDATE_TAR%" del /q "%BUNMASKA_UPDATE_TAR%"',
  'start "" /d "%BUNMASKA_UPDATE_ROOT%" "%BUNMASKA_UPDATE_ROOT%\\%BUNMASKA_UPDATE_EXE%"',
  '(goto) 2>nul & del "%~f0"',
  '',
].join('\r\n');

/** The values {@link WINDOWS_INSTALL_SCRIPT} reads; never part of its text. */
export const windowsHelperEnv = (spec: WindowsInstallSpec): Record<string, string> => {
  const { staging, old } = swapDirs(spec.installRoot, spec.pid);
  return {
    BUNMASKA_UPDATE_PID: String(spec.pid),
    BUNMASKA_UPDATE_TAR: spec.tarPath,
    BUNMASKA_UPDATE_ROOT: spec.installRoot,
    BUNMASKA_UPDATE_STAGING: staging,
    BUNMASKA_UPDATE_OLD: old,
    BUNMASKA_UPDATE_BUNDLE: spec.bundleDirName,
    BUNMASKA_UPDATE_EXE: spec.exeName,
  };
};

/** cmd from System32 running `install.cmd` from its cwd: no path, so nothing for cmd to quote. */
export const windowsHelperArgv = (): string[] => [
  win32.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'cmd.exe'),
  '/d',
  '/v:off',
  '/c',
  'install.cmd',
];
