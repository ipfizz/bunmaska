import './bootstrap';

export { App, app } from './api/app';
export type { LoginItemSettings } from './api/app-shell';
export type { CommandLine } from './api/app-command-line';
export type { Dock } from './api/app-desktop';
export {
  type AutoUpdater,
  AutoUpdaterImpl,
  autoUpdater,
  type UpdateCheckResult,
  type UpdateInfo,
} from './api/auto-updater';
export type { AutoUpdaterDeps, FeedURLOptions, StagedUpdate } from './api/update-feed';
export { BrowserWindow } from './api/browser-window';
export type {
  BrowserWindowOptions,
  BrowserWindowOptions as BrowserWindowConstructorOptions,
  WebPreferences,
} from './api/browser-window-options';
export { type LoadFileOptions, WebContents } from './api/web-contents';
export type {
  HandlerDetails,
  PostBody,
  Referrer,
  WindowOpenHandlerResult,
  WindowOpenHandlerResult as WindowOpenHandlerResponse,
} from './api/window-open';
export { webContents } from './api/web-contents-module';
export { type IpcMainEvent, type IpcMainInvokeEvent, ipcMain } from './api/ipc-main';
export { clipboard, type Clipboard } from './api/clipboard';
export { type CrashReport, crashReporter } from './api/crash-reporter';
export { dialog, type Dialog } from './api/dialog';
export type {
  FileFilter,
  MessageBoxOptions,
  MessageBoxReturnValue,
  MessageBoxSyncOptions,
  OpenDialogOptions,
  OpenDialogReturnValue,
  SaveDialogOptions,
  SaveDialogReturnValue,
} from './api/dialog-options';
export { type GlobalShortcut, globalShortcut } from './api/global-shortcut';
export {
  Menu,
  MenuItem,
  type MenuItemClick,
  type MenuItemOptions,
  type MenuItemOptions as MenuItemConstructorOptions,
  type MenuItemType,
} from './api/menu';
export type { MenuPopupOptions, MenuPopupOptions as PopupOptions } from './api/menu-popup';
export { NativeImage, nativeImage } from './api/native-image';
export { nativeTheme, type NativeTheme } from './api/native-theme';
export { Notification, type NotificationOptions } from './api/notification';
export { type PowerMonitor, powerMonitor } from './api/power-monitor';
export { type PowerSaveBlocker, powerSaveBlocker } from './api/power-save-blocker';
export {
  type CustomScheme,
  DEFAULT_MIME_TYPE,
  type Privileges,
  type ProtocolHandler,
  type ProtocolRequest,
  type ProtocolResponse,
  protocol,
} from './api/protocol';
export { type SafeStorage, safeStorage } from './api/safe-storage';
export { type Display, screen, type Size } from './api/screen';
export type { Cookie, CookieFilter, CookieSetDetails } from '../common/cookie-util';
export {
  Cookies,
  type Permission,
  type PermissionCheckHandler,
  type PermissionRequestDetails,
  type PermissionRequestHandler,
  type PreloadScript,
  type PreloadScriptRegistration,
  Session,
  session,
} from './api/session';
export { shell, type Shell } from './api/shell';
export {
  type MediaAccessStatus,
  type SystemPreferences,
  systemPreferences,
  type UserDefaultType,
  type UserDefaultTypes,
} from './api/system-preferences';
export { Tray } from './api/tray';
export type { KeyboardInputEvent, MouseInputEvent, NativeInputEvent } from './platform/native';
export type { Point, TrayImageOptions } from './platform/services';
export {
  FFIError,
  InvalidArgumentError,
  BunmaskaError,
  type BunmaskaErrorOptions,
  UnsupportedPlatformError,
} from '../common/errors';
export {
  type LogLevel,
  type LogRecord,
  type LogSink,
  setLogLevel,
  setLogSink,
} from '../common/logger';
export { currentPlatform, isSupported, type Platform } from '../common/platform';
export { BUNMASKA_VERSION } from '../common/version';
export type { Rect, Rect as Rectangle } from './platform/native';
