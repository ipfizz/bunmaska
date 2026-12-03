/**
 * Every module `require('electron')` exposes in the main process (Electron's browser and
 * common `module-list.ts`, D028). Synced by hand: adding a name is a parity decision.
 */
export const KNOWN_ELECTRON_MODULES = [
  'app',
  'autoUpdater',
  'BaseWindow',
  'BrowserView',
  'BrowserWindow',
  'clipboard',
  'contentTracing',
  'crashReporter',
  'desktopCapturer',
  'dialog',
  'globalShortcut',
  'ipcMain',
  'ImageView',
  'inAppPurchase',
  'Menu',
  'MenuItem',
  'MessageChannelMain',
  'nativeImage',
  'nativeTheme',
  'net',
  'netLog',
  'Notification',
  'powerMonitor',
  'powerSaveBlocker',
  'protocol',
  'pushNotifications',
  'safeStorage',
  'screen',
  'ServiceWorkerMain',
  'session',
  'sharedTexture',
  'ShareMenu',
  'shell',
  'systemPreferences',
  'TouchBar',
  'Tray',
  'utilityProcess',
  'View',
  'webContents',
  'WebContentsView',
  'webFrameMain',
] as const;

export type ElectronModuleName = (typeof KNOWN_ELECTRON_MODULES)[number];

export const IMPLEMENTED_MODULES = [
  'app',
  'autoUpdater',
  'BrowserWindow',
  'webContents',
  'ipcMain',
  'clipboard',
  'dialog',
  'globalShortcut',
  'Menu',
  'MenuItem',
  'nativeImage',
  'nativeTheme',
  'Notification',
  'powerMonitor',
  'powerSaveBlocker',
  'protocol',
  'safeStorage',
  'screen',
  'session',
  'shell',
  'Tray',
] as const;

const implemented: ReadonlySet<string> = new Set(IMPLEMENTED_MODULES);

export const isImplemented = (name: string): boolean => implemented.has(name);

const PARITY_URL = 'https://bunmaska.org/docs/migrating/parity';

const ONE_VIEW = 'use a BrowserWindow per web view';

/** Left out by design, as parity.md's "Out of scope by design" lists: what to use instead, if anything. */
const OUT_OF_SCOPE: Readonly<Record<string, string>> = {
  BaseWindow: ONE_VIEW,
  BrowserView: ONE_VIEW,
  ImageView: ONE_VIEW,
  View: ONE_VIEW,
  WebContentsView: ONE_VIEW,
  net: 'use fetch in the main process',
  netLog: 'use fetch in the main process',
  utilityProcess: 'use Bun.spawn or a Worker',
  contentTracing: '',
  desktopCapturer: '',
  inAppPurchase: '',
  pushNotifications: '',
  sharedTexture: '',
  TouchBar: '',
};

export const notImplementedMessage = (name: string): string => {
  const instead = OUT_OF_SCOPE[name];
  if (instead === undefined) {
    return `Bunmaska: '${name}' is not implemented yet. See ${PARITY_URL}`;
  }
  const hint = instead === '' ? '' : `; ${instead}`;
  return `Bunmaska: '${name}' is out of scope by design${hint}. See ${PARITY_URL}#out-of-scope-by-design`;
};
