import type { MenuItemOptions } from './menu';
import type { RoleEnv } from './menu-roles';

/** Electron's roles that expand into a standard submenu. */
export type MenuMacroRole =
  | 'appMenu'
  | 'fileMenu'
  | 'editMenu'
  | 'viewMenu'
  | 'windowMenu'
  | 'shareMenu';

const SEPARATOR: MenuItemOptions = { type: 'separator' };
const FRONT: MenuItemOptions = { role: 'front' };
const CLOSE: MenuItemOptions = { role: 'close' };

const OTHER_EDIT_TAIL: MenuItemOptions[] = [{ role: 'delete' }, SEPARATOR, { role: 'selectAll' }];

const MAC_EDIT_TAIL: MenuItemOptions[] = [
  { role: 'pasteAndMatchStyle' },
  { role: 'delete' },
  { role: 'selectAll' },
  SEPARATOR,
  {
    label: 'Substitutions',
    submenu: [
      { role: 'showSubstitutions' },
      SEPARATOR,
      { role: 'toggleSmartQuotes' },
      { role: 'toggleSmartDashes' },
      { role: 'toggleTextReplacement' },
    ],
  },
  { label: 'Speech', submenu: [{ role: 'startSpeaking' }, { role: 'stopSpeaking' }] },
];

/** Electron's per-OS templates for the roles that expand into a standard submenu. */
export const MACROS: Record<
  MenuMacroRole,
  {
    readonly label: string | ((env: RoleEnv) => string);
    readonly submenu: (env: RoleEnv) => MenuItemOptions[];
  }
> = {
  appMenu: {
    label: (env) => env.appName,
    submenu: () => [
      { role: 'about' },
      SEPARATOR,
      { role: 'services' },
      SEPARATOR,
      { role: 'hide' },
      { role: 'hideOthers' },
      { role: 'unhide' },
      SEPARATOR,
      { role: 'quit' },
    ],
  },
  fileMenu: {
    label: 'File',
    submenu: (env) => [{ role: env.platform === 'macos' ? 'close' : 'quit' }],
  },
  editMenu: {
    label: 'Edit',
    submenu: (env) => [
      { role: 'undo' },
      { role: 'redo' },
      SEPARATOR,
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      ...(env.platform === 'macos' ? MAC_EDIT_TAIL : OTHER_EDIT_TAIL),
    ],
  },
  viewMenu: {
    label: 'View',
    submenu: () => [
      { role: 'reload' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
      SEPARATOR,
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      SEPARATOR,
      { role: 'togglefullscreen' },
    ],
  },
  windowMenu: {
    label: 'Window',
    submenu: (env) => [
      { role: 'minimize' },
      { role: 'zoom' },
      ...(env.platform === 'macos' ? [SEPARATOR, FRONT] : [CLOSE]),
    ],
  },
  shareMenu: { label: 'Share', submenu: () => [] },
};
