import { currentPlatform, type Platform } from '../../common/platform';
import type { MenuWindowAction } from '../platform/services';
import type { MenuItemOptions } from './menu';
import { MACROS, type MenuMacroRole } from './menu-role-macros';
import { currentWindowResolver } from './menu-popup';
import type { WebContents } from './web-contents';

/** Electron's `MenuItem.role` values that are one item (D035, D039). */
export type MenuRole =
  | 'undo'
  | 'redo'
  | 'cut'
  | 'copy'
  | 'paste'
  | 'pasteAndMatchStyle'
  | 'delete'
  | 'selectAll'
  | 'reload'
  | 'forceReload'
  | 'toggleDevTools'
  | 'resetZoom'
  | 'zoomIn'
  | 'zoomOut'
  | 'toggleSpellChecker'
  | 'togglefullscreen'
  | 'window'
  | 'minimize'
  | 'close'
  | 'help'
  | 'about'
  | 'services'
  | 'hide'
  | 'hideOthers'
  | 'unhide'
  | 'quit'
  | 'showSubstitutions'
  | 'toggleSmartQuotes'
  | 'toggleSmartDashes'
  | 'toggleTextReplacement'
  | 'startSpeaking'
  | 'stopSpeaking'
  | 'zoom'
  | 'front'
  | 'recentDocuments'
  | 'clearRecentDocuments'
  | 'toggleTabBar'
  | 'selectNextTab'
  | 'selectPreviousTab'
  | 'showAllTabs'
  | 'mergeAllWindows'
  | 'moveTabToNewWindow';

/** What roles need from `app`, installed by it at load: importing it here would be a cycle. */
export type AppHooks = {
  readonly quit: () => void;
  readonly showAboutPanel: () => void;
  readonly name: () => string;
};

let appHooks: AppHooks | undefined;

/** Returns the hooks it replaced, so a test can put them back. @internal */
export const installAppHooks = (hooks: AppHooks | undefined): AppHooks | undefined => {
  const previous = appHooks;
  appHooks = hooks;
  return previous;
};

export type RoleEnv = { readonly platform: Platform; readonly appName: string };

type PerOs<T> = T | ((env: RoleEnv) => T);

const onMac =
  <T>(mac: T, elsewhere: T) =>
  (env: RoleEnv): T =>
    env.platform === 'macos' ? mac : elsewhere;

type RoleDefault = {
  readonly label: PerOs<string>;
  readonly accelerator?: PerOs<string | undefined>;
  /** Linux: the WebKitGTK editing command run on the window's own view (D039). */
  readonly editingCommand?: string;
  /** Linux and Windows: the op run on the activating window. */
  readonly windowAction?: MenuWindowAction;
  /** Electron's JS action; `false` when nothing was there to act on, so the item's click runs. */
  readonly action?: () => boolean;
};

/** Electron's view roles act on the focused window's page. */
const onFocusedPage = (act: (contents: WebContents) => void) => (): boolean => {
  const contents = currentWindowResolver()?.focusedWindow()?.webContents;
  if (contents === undefined) {
    return false;
  }
  act(contents);
  return true;
};

const fromApp = (act: (hooks: AppHooks) => void) => (): boolean => {
  if (appHooks !== undefined) {
    act(appHooks);
  }
  return appHooks !== undefined;
};

/** Electron's labels, accelerators and actions; macOS runs most roles through a selector instead. */
const ROLE_DEFAULTS: Record<MenuRole, RoleDefault> = {
  undo: { label: 'Undo', accelerator: 'CommandOrControl+Z', editingCommand: 'Undo' },
  redo: {
    label: 'Redo',
    accelerator: (env) => (env.platform === 'windows' ? 'Control+Y' : 'Shift+CommandOrControl+Z'),
    editingCommand: 'Redo',
  },
  cut: { label: 'Cut', accelerator: 'CommandOrControl+X', editingCommand: 'Cut' },
  copy: { label: 'Copy', accelerator: 'CommandOrControl+C', editingCommand: 'Copy' },
  paste: { label: 'Paste', accelerator: 'CommandOrControl+V', editingCommand: 'Paste' },
  pasteAndMatchStyle: {
    label: 'Paste and Match Style',
    accelerator: onMac('Cmd+Option+Shift+V', 'Shift+CommandOrControl+V'),
    editingCommand: 'PasteAsPlainText',
  },
  delete: { label: 'Delete', editingCommand: 'Delete' },
  selectAll: {
    label: 'Select All',
    accelerator: 'CommandOrControl+A',
    editingCommand: 'SelectAll',
  },
  reload: {
    label: 'Reload',
    accelerator: 'CmdOrCtrl+R',
    action: onFocusedPage((page) => page.reload()),
  },
  forceReload: {
    label: 'Force Reload',
    accelerator: 'Shift+CmdOrCtrl+R',
    action: onFocusedPage((page) => page.reloadIgnoringCache()),
  },
  toggleDevTools: {
    label: 'Toggle Developer Tools',
    accelerator: onMac('Alt+Command+I', 'Ctrl+Shift+I'),
    action: onFocusedPage((page) => page.toggleDevTools()),
  },
  resetZoom: {
    label: 'Actual Size',
    accelerator: 'CommandOrControl+0',
    action: onFocusedPage((page) => page.setZoomLevel(0)),
  },
  zoomIn: {
    label: 'Zoom In',
    accelerator: 'CommandOrControl+Plus',
    action: onFocusedPage((page) => page.setZoomLevel(page.getZoomLevel() + 0.5)),
  },
  zoomOut: {
    label: 'Zoom Out',
    accelerator: 'CommandOrControl+-',
    action: onFocusedPage((page) => page.setZoomLevel(page.getZoomLevel() - 0.5)),
  },
  toggleSpellChecker: { label: 'Check Spelling While Typing' },
  togglefullscreen: {
    label: 'Toggle Full Screen',
    accelerator: onMac('Control+Command+F', 'F11'),
    windowAction: 'togglefullscreen',
  },
  window: { label: 'Window' },
  minimize: { label: 'Minimize', accelerator: 'CommandOrControl+M', windowAction: 'minimize' },
  close: {
    label: onMac('Close Window', 'Close'),
    accelerator: 'CommandOrControl+W',
    windowAction: 'close',
  },
  help: { label: 'Help' },
  about: {
    label: (env) => (env.platform === 'linux' ? 'About' : `About ${env.appName}`),
    action: fromApp((hooks) => hooks.showAboutPanel()),
  },
  services: { label: 'Services' },
  hide: { label: (env) => `Hide ${env.appName}`, accelerator: 'Command+H' },
  hideOthers: { label: 'Hide Others', accelerator: 'Command+Alt+H' },
  unhide: { label: 'Show All' },
  quit: {
    label: (env) =>
      env.platform === 'macos'
        ? `Quit ${env.appName}`
        : env.platform === 'windows'
          ? 'Exit'
          : 'Quit',
    accelerator: (env) => (env.platform === 'windows' ? undefined : 'CommandOrControl+Q'),
    action: fromApp((hooks) => hooks.quit()),
  },
  showSubstitutions: { label: 'Show Substitutions' },
  toggleSmartQuotes: { label: 'Smart Quotes' },
  toggleSmartDashes: { label: 'Smart Dashes' },
  toggleTextReplacement: { label: 'Text Replacement' },
  startSpeaking: { label: 'Start Speaking' },
  stopSpeaking: { label: 'Stop Speaking' },
  zoom: { label: 'Zoom', windowAction: 'zoom' },
  front: { label: 'Bring All to Front' },
  recentDocuments: { label: 'Open Recent' },
  clearRecentDocuments: { label: 'Clear Menu' },
  // Electron gives the tab roles no label either.
  toggleTabBar: { label: '' },
  selectNextTab: { label: '' },
  selectPreviousTab: { label: '' },
  showAllTabs: { label: '' },
  mergeAllWindows: { label: '' },
  moveTabToNewWindow: { label: '' },
};

/** Electron matches roles case-insensitively. */
const ROLE_NAMES = new Map(
  [...Object.keys(ROLE_DEFAULTS), ...Object.keys(MACROS)].map((role) => [role.toLowerCase(), role]),
);

const isMacroRole = (role: string): role is MenuMacroRole => Object.hasOwn(MACROS, role);

const valueFor = <T>(value: PerOs<T>, env: RoleEnv): T =>
  typeof value === 'function' ? (value as (env: RoleEnv) => T)(env) : value;

export type ResolvedRole = {
  readonly role: MenuRole | MenuMacroRole;
  readonly label: string;
  readonly accelerator: string | undefined;
  readonly submenu: MenuItemOptions[] | undefined;
};

/** Electron's defaults for `name` on this OS; `undefined` for an unknown role. */
export const resolveRole = (
  name: string,
  env: RoleEnv = { platform: currentPlatform(), appName: appHooks?.name() ?? '' },
): ResolvedRole | undefined => {
  const role = ROLE_NAMES.get(name.toLowerCase()) as MenuRole | MenuMacroRole | undefined;
  if (role === undefined) {
    return undefined;
  }
  if (isMacroRole(role)) {
    const macro = MACROS[role];
    return {
      role,
      label: valueFor(macro.label, env),
      accelerator: undefined,
      submenu: macro.submenu(env),
    };
  }
  const defaults = ROLE_DEFAULTS[role];
  return {
    role,
    label: valueFor(defaults.label, env),
    accelerator:
      defaults.accelerator === undefined ? undefined : valueFor(defaults.accelerator, env),
    // macOS fills the Services submenu itself.
    submenu: role === 'services' ? [] : undefined,
  };
};

/** The spec fields a role adds: its name, and its Linux/Windows native action. */
export const roleSpecFields = (
  role: MenuRole | MenuMacroRole,
): {
  readonly role: string;
  readonly editingCommand?: string;
  readonly windowAction?: MenuWindowAction;
} => {
  const defaults = isMacroRole(role) ? undefined : ROLE_DEFAULTS[role];
  return {
    role,
    ...(defaults?.editingCommand !== undefined ? { editingCommand: defaults.editingCommand } : {}),
    ...(defaults?.windowAction !== undefined ? { windowAction: defaults.windowAction } : {}),
  };
};

/** Electron's JS action for `role`, if it has one. */
export const roleAction = (role: MenuRole | MenuMacroRole): (() => boolean) | undefined =>
  isMacroRole(role) ? undefined : ROLE_DEFAULTS[role].action;
