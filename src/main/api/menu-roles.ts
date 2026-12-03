import type { MenuWindowAction } from '../platform/services';
import type { MenuItemOptions } from './menu';

/** Electron's `MenuItem.role`: a default label, accelerator and native action (D035, D039). */
export type MenuRole =
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'pasteAndMatchStyle'
  | 'delete'
  | 'selectAll'
  | 'minimize'
  | 'close'
  | 'zoom'
  | 'quit'
  | 'togglefullscreen'
  | 'about'
  | 'hide'
  | 'hideOthers'
  | 'unhide';

/** A role that expands into a standard submenu. */
export type MenuMacroRole = 'editMenu' | 'windowMenu'; // ponytail: no appMenu/fileMenu/viewMenu; unknown roles degrade to plain items

/** Electron's other roles: typed so templates compile, they degrade to plain items. */
export type UnsupportedRole =
  | 'reload'
  | 'forceReload'
  | 'toggleDevTools'
  | 'resetZoom'
  | 'zoomIn'
  | 'zoomOut'
  | 'toggleSpellChecker'
  | 'window'
  | 'help'
  | 'services'
  | 'showSubstitutions'
  | 'toggleSmartQuotes'
  | 'toggleSmartDashes'
  | 'toggleTextReplacement'
  | 'startSpeaking'
  | 'stopSpeaking'
  | 'front'
  | 'appMenu'
  | 'fileMenu'
  | 'viewMenu'
  | 'shareMenu'
  | 'recentDocuments'
  | 'toggleTabBar'
  | 'selectNextTab'
  | 'selectPreviousTab'
  | 'showAllTabs'
  | 'mergeAllWindows'
  | 'clearRecentDocuments'
  | 'moveTabToNewWindow';

/**
 * macOS runs a role through its first-responder selector (D035); `editingCommand` or
 * `windowAction` drive Linux (D039); Windows runs only `windowAction`, its editing roles are inert.
 */
export const ROLE_DEFAULTS: Record<
  MenuRole,
  {
    label: string;
    accelerator?: string;
    editingCommand?: string;
    windowAction?: MenuWindowAction;
  }
> = {
  undo: {
    label: 'Undo',
    accelerator: 'CommandOrControl+Z',
    editingCommand: 'Undo',
  },
  redo: {
    label: 'Redo',
    accelerator: 'Shift+CommandOrControl+Z',
    editingCommand: 'Redo',
  },
  cut: {
    label: 'Cut',
    accelerator: 'CommandOrControl+X',
    editingCommand: 'Cut',
  },
  copy: {
    label: 'Copy',
    accelerator: 'CommandOrControl+C',
    editingCommand: 'Copy',
  },
  paste: {
    label: 'Paste',
    accelerator: 'CommandOrControl+V',
    editingCommand: 'Paste',
  },
  pasteAndMatchStyle: {
    label: 'Paste and Match Style',
    accelerator: 'Option+Shift+CommandOrControl+V',
    editingCommand: 'PasteAsPlainText',
  },
  delete: { label: 'Delete', editingCommand: 'Delete' },
  selectAll: {
    label: 'Select All',
    accelerator: 'CommandOrControl+A',
    editingCommand: 'SelectAll',
  },
  minimize: {
    label: 'Minimize',
    accelerator: 'CommandOrControl+M',
    windowAction: 'minimize',
  },
  close: {
    label: 'Close Window',
    accelerator: 'CommandOrControl+W',
    windowAction: 'close',
  },
  zoom: { label: 'Zoom', windowAction: 'zoom' },
  quit: { label: 'Quit', accelerator: 'CommandOrControl+Q' },
  togglefullscreen: {
    label: 'Toggle Full Screen',
    accelerator: 'Control+Command+F',
    windowAction: 'togglefullscreen',
  },
  about: { label: 'About' },
  hide: { label: 'Hide', accelerator: 'Command+H' },
  hideOthers: {
    label: 'Hide Others',
    accelerator: 'Command+Alt+H',
  },
  unhide: { label: 'Show All' },
};

/** Electron's defaults, minus the deferred items. */
export const MACRO_ROLE_SUBMENUS: Record<
  MenuMacroRole,
  { readonly label: string; readonly submenu: ReadonlyArray<MenuItemOptions> }
> = {
  editMenu: {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'separator' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'pasteAndMatchStyle' },
      { role: 'delete' },
      { role: 'selectAll' },
    ],
  },
  windowMenu: {
    label: 'Window',
    submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'close' }],
  },
};

export const isMacroRole = (role: string): role is MenuMacroRole =>
  Object.hasOwn(MACRO_ROLE_SUBMENUS, role);

export const isRole = (role: string): role is MenuRole => Object.hasOwn(ROLE_DEFAULTS, role);

/** Electron matches roles case-insensitively. */
export const ROLE_NAMES = new Map(
  [...Object.keys(ROLE_DEFAULTS), ...Object.keys(MACRO_ROLE_SUBMENUS)].map((r) => [
    r.toLowerCase(),
    r,
  ]),
);

let quitHandler: (() => void) | undefined;

/** Called by `app` at load so the quit role can run `app.quit()` without an import cycle. @internal */
export const installQuitHandler = (handler: () => void): void => {
  quitHandler = handler;
};

/** Runs the quit role's `app.quit()`. */
export const quitApp = (): void => {
  quitHandler?.();
};
