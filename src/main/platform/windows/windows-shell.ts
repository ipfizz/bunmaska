import { win32 } from 'node:path';
import { createLogger } from '../../../common/logger';
import type { ShellBackend } from '../services';
import { wstr } from './win32';
import { loadUser32 } from './win32-ffi';
import { loadShell32, SHELL_EXECUTE_SUCCESS_THRESHOLD, SW_SHOWNORMAL } from './win32-shell-ffi';

/** `ShellExecuteW(NULL, "open", target, params)`; true on success. */
const shellOpen = (target: string, params?: string): boolean => {
  const result = loadShell32().symbols.ShellExecuteW(
    0n,
    wstr('open'),
    wstr(target),
    params === undefined ? null : wstr(params),
    null,
    SW_SHOWNORMAL,
  );
  return result > SHELL_EXECUTE_SUCCESS_THRESHOLD;
};

const percentEncode = (char: string): string =>
  Array.from(new TextEncoder().encode(char), (byte) => `%${byte.toString(16).padStart(2, '0')}`)
    .join('')
    .toUpperCase();

/**
 * The URL as Electron hands it to ShellExecuteW: Chromium's EscapeExternalHandlerValue, quoted. A
 * handler's command line takes it in place of "%1" verbatim, so a raw quote or space would end
 * the argument and add flags of the page's choosing (the CVE-2018-1000006 class).
 */
export const externalHandlerArgument = (url: string): string =>
  `"${url.replace(/%(?![0-9A-Fa-f]{2})|[^A-Za-z0-9;/?:@&=+$,!'()*\-._~#[\]%]/gu, percentEncode)}"`;

/**
 * Explorer's `/select,"<path>"` argument, or `undefined` for a path a caller must not
 * forward: a quote would end the argument and inject more, a relative path resolves
 * against Explorer's own cwd.
 */
export const explorerSelectArgs = (path: string): string | undefined =>
  path.includes('"') || !win32.isAbsolute(path) ? undefined : `/select,"${path}"`;

const log = createLogger('windows-shell');

/** `app.setAppUserModelId`: Electron's call; a rejected id is logged, as Windows only returns an HRESULT. */
export const setAppUserModelId = (id: string): void => {
  const result = loadShell32().symbols.SetCurrentProcessExplicitAppUserModelID(wstr(id));
  if (result !== 0) {
    log.warn(`app.setAppUserModelId('${id}') failed with HRESULT 0x${(result >>> 0).toString(16)}`);
  }
};

export const windowsShellBackend: ShellBackend = {
  openExternal(url: string): boolean {
    return shellOpen(externalHandlerArgument(url));
  },

  openPath(path: string): boolean {
    return shellOpen(path);
  },

  showItemInFolder(path: string): void {
    const args = explorerSelectArgs(path);
    if (args !== undefined) {
      shellOpen('explorer.exe', args);
    }
  },

  beep(): void {
    loadUser32().symbols.MessageBeep(0xffffffff);
  },
};
