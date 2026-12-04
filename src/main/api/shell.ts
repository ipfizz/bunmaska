import { realpathSync, statSync } from 'node:fs';
import { extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { currentPlatform } from '../../common/platform';
import { service } from '../platform/index';

const { get: getBackend, setForTesting } = service('shell');

/** @internal */
export const setShellBackendForTesting = setForTesting;

export type Shell = {
  /** Resolves `false` for a non-URL, a `file:` URL that would start a program, or a failed launch. */
  openExternal(url: string): Promise<boolean>;
  /** Resolves `''` on success, else an error string. */
  openPath(path: string): Promise<string>;
  showItemInFolder(path: string): void;
  beep(): void;
};

/**
 * An absolute URL only, as Electron requires. Windows `ShellExecuteW` would otherwise run a
 * bare path or program name (`C:\x\payload.exe`, `calc`), and a one-letter scheme is a drive.
 */
const isExternalUrl = (url: string): boolean =>
  URL.canParse(url) && new URL(url).protocol.length > 2;

/** Types the OS launcher runs, or follows to another target, instead of opening as a document. */
const PROGRAM_EXTENSIONS: ReadonlySet<string> = new Set(
  [
    // Windows
    'appinstaller application appref-ms appx bat chm cmd com cpl exe gadget hta inf jar js jse lnk',
    'msc msi msix msp pif ps1 reg scf scr settingcontent-ms url vb vbe vbs ws wsf wsh',
    // macOS
    'action app command fileloc inetloc mpkg pkg prefpane terminal tool webloc workflow',
    // Linux
    'appimage desktop run sh',
  ]
    .join(' ')
    .split(' '),
);

/**
 * A `file:` URL that would start a program: one on another host (a UNC share), or whose target
 * is an executable, script, app bundle, installer or shortcut. A page's URL reaches openExternal
 * through setWindowOpenHandler, so this is Electron's checklist #15 RCE; openPath takes local paths.
 */
const launchesProgram = (url: URL): boolean => {
  if (url.hostname !== '' && url.hostname !== 'localhost') {
    return true;
  }
  let target: string;
  try {
    const path = fileURLToPath(url);
    // A UNC share spelled file:////host; resolving it would already reach the host.
    if (/^[\\/]{2}/.test(path)) {
      return true;
    }
    target = realpathSync(path);
  } catch {
    return true; // nothing local to open: refuse rather than let the OS resolve it
  }
  if (PROGRAM_EXTENSIONS.has(extname(target).slice(1).toLowerCase())) {
    return true;
  }
  const stats = statSync(target);
  return currentPlatform() !== 'windows' && stats.isFile() && (stats.mode & 0o111) !== 0;
};

export const shell: Shell = {
  openExternal(url) {
    if (!isExternalUrl(url)) {
      return Promise.resolve(false);
    }
    const parsed = new URL(url);
    if (parsed.protocol === 'file:' && launchesProgram(parsed)) {
      return Promise.resolve(false);
    }
    // Encoded, as Electron's GURL does: macOS 13's NSURL rejects a raw space or non-ASCII.
    return Promise.resolve(getBackend().openExternal(parsed.href));
  },
  openPath(path) {
    const ok = getBackend().openPath(path);
    return Promise.resolve(ok ? '' : `Failed to open path: ${path}`);
  },
  showItemInFolder(path) {
    getBackend().showItemInFolder(path);
  },
  beep() {
    getBackend().beep();
  },
};
