import { createLogger } from '../../common/logger';
import { currentPlatform } from '../../common/platform';
import { unsupportedMember } from '../member-shims';
import type { NativeWindowOptions } from '../platform/native';
import type { Point } from '../platform/services';
import { app } from './app';
import type { BrowserWindow } from './browser-window';
import type { NativeImage } from './native-image';
import { loadWindowPreloads } from './preload';
import { dispatchProtocolRequest, protocol } from './protocol';
import { type Session, session } from './session';

export type WebPreferences = {
  /**
   * Script run before the page's own, in an isolated world (`contextIsolation: true`); expose
   * to the page with `contextBridge.exposeInMainWorld`. Windows has no isolated world yet: the
   * preload and `__bunmaska` are page-visible there, so treat loaded content as trusted.
   */
  readonly preload?: string;
  /** `false` keeps the inspector shut: `webContents.openDevTools()` does nothing. Defaults to `true`. */
  readonly devTools?: boolean;
  /**
   * WebKit ignores it. The Blink engine has no renderer sandbox, so it loads remote http(s) pages
   * only in a window that turns the sandbox off with `false`, Electron's opt-out.
   */
  readonly sandbox?: boolean;
} & IgnoredWebPreferences;

/** Electron's keys Bunmaska ignores, typed so Electron code compiles: WebKit decides these. */
type IgnoredWebPreferences = {
  readonly contextIsolation?: boolean;
  readonly nodeIntegration?: boolean;
  readonly nodeIntegrationInWorker?: boolean;
  readonly nodeIntegrationInSubFrames?: boolean;
  readonly session?: Session;
  /** Only `''`, the default session: Bunmaska has one, so a named partition throws. */
  readonly partition?: string;
  readonly webSecurity?: boolean;
  readonly allowRunningInsecureContent?: boolean;
  readonly javascript?: boolean;
  readonly images?: boolean;
  readonly webgl?: boolean;
  readonly plugins?: boolean;
  readonly experimentalFeatures?: boolean;
  readonly scrollBounce?: boolean;
  readonly spellcheck?: boolean;
  readonly webviewTag?: boolean;
  readonly backgroundThrottling?: boolean;
  readonly offscreen?: boolean;
  readonly zoomFactor?: number;
  readonly additionalArguments?: readonly string[];
  readonly safeDialogs?: boolean;
  readonly disableDialogs?: boolean;
  readonly navigateOnDragDrop?: boolean;
  readonly autoplayPolicy?:
    | 'no-user-gesture-required'
    | 'user-gesture-required'
    | 'document-user-activation-required';
  readonly disableHtmlFullscreenWindowResize?: boolean;
  readonly enableWebSQL?: boolean;
  readonly defaultFontFamily?: Readonly<Record<string, string>>;
  readonly defaultFontSize?: number;
  readonly defaultMonospaceFontSize?: number;
  readonly minimumFontSize?: number;
  readonly defaultEncoding?: string;
  readonly transparent?: boolean;
};

export type BrowserWindowOptions = {
  /** The window's outer width, frame included, unless {@link useContentSize}. */
  readonly width?: number;
  readonly height?: number;
  /** macOS: `width` and `height` size the web page, not the window. Defaults to `false`. */
  readonly useContentSize?: boolean;
  readonly title?: string;
  /** Defaults to `true`. */
  readonly show?: boolean;
  /** Defaults to `true`. */
  readonly resizable?: boolean;
  /** `false` opens a frameless window. Defaults to `true`. */
  readonly frame?: boolean;
  /** Defaults to `false`. */
  readonly fullscreen?: boolean;
  /** With `y`, the top-left corner in screen pixels; Linux ignores it (GTK 4). */
  readonly x?: number;
  readonly y?: number;
  /** Without `x` and `y`. */
  readonly center?: boolean;
  readonly minWidth?: number;
  readonly minHeight?: number;
  readonly alwaysOnTop?: boolean;
  /** `[0, 1]`. */
  readonly opacity?: number;
  /** Linux and Windows: start with the menu bar hidden; Alt does not reveal it. */
  readonly autoHideMenuBar?: boolean;
  readonly webPreferences?: WebPreferences;
} & IgnoredWindowOptions;

/** Electron's keys Bunmaska ignores, typed so Electron code compiles; the docs list each one. */
type IgnoredWindowOptions = {
  readonly maxWidth?: number;
  readonly maxHeight?: number;
  readonly movable?: boolean;
  readonly minimizable?: boolean;
  readonly maximizable?: boolean;
  readonly closable?: boolean;
  readonly focusable?: boolean;
  readonly fullscreenable?: boolean;
  readonly simpleFullscreen?: boolean;
  readonly skipTaskbar?: boolean;
  readonly hiddenInMissionControl?: boolean;
  readonly kiosk?: boolean;
  readonly icon?: string | NativeImage;
  readonly paintWhenInitiallyHidden?: boolean;
  readonly parent?: BrowserWindow;
  readonly modal?: boolean;
  readonly acceptFirstMouse?: boolean;
  readonly disableAutoHideCursor?: boolean;
  readonly enableLargerThanScreen?: boolean;
  readonly backgroundColor?: string;
  readonly hasShadow?: boolean;
  readonly darkTheme?: boolean;
  readonly transparent?: boolean;
  readonly type?: string;
  readonly visualEffectState?: 'followWindow' | 'active' | 'inactive';
  readonly titleBarStyle?: 'default' | 'hidden' | 'hiddenInset' | 'customButtonsOnHover';
  readonly titleBarOverlay?:
    | boolean
    | { readonly color?: string; readonly symbolColor?: string; readonly height?: number };
  readonly trafficLightPosition?: Point;
  readonly roundedCorners?: boolean;
  readonly thickFrame?: boolean;
  readonly vibrancy?: string;
  readonly backgroundMaterial?: string;
  readonly zoomToPageWidth?: boolean;
  readonly tabbingIdentifier?: string;
};

const log = createLogger('browser-window');

/** The seam's options: Electron's size and title (the app's name) defaults, the preload, the schemes. */
export const nativeWindowOptions = (options: BrowserWindowOptions): NativeWindowOptions => {
  // Bunmaska has one session, so every window runs the default session's frame preloads.
  const ses = session.defaultSession;
  const preloadScript = loadWindowPreloads([
    ...ses.getPreloads(),
    ...ses
      .getPreloadScripts()
      .flatMap((script) => (script.type === 'frame' ? [script.filePath] : [])),
    options.webPreferences?.preload,
  ]);
  const schemes = protocol.getRegisteredSchemes();
  return {
    width: options.width ?? 800,
    height: options.height ?? 600,
    title: options.title ?? app.getName(),
    // Shown once its events are wired, so the first `show` and `focus` reach them.
    show: false,
    ...(preloadScript !== undefined ? { preloadScript } : {}),
    ...(schemes.length > 0 ? { protocol: { schemes, dispatch: dispatchProtocolRequest } } : {}),
    ...(options.resizable !== undefined ? { resizable: options.resizable } : {}),
    ...(options.frame !== undefined ? { frame: options.frame } : {}),
    ...(options.fullscreen !== undefined ? { fullscreen: options.fullscreen } : {}),
    ...(options.useContentSize === true ? { useContentSize: true } : {}),
    ...(options.webPreferences?.sandbox === false ? { sandbox: false } : {}),
  };
};

/** A named partition would silently share the one session's cookies and storage, so it throws. */
export const refuseUnsupportedOptions = (options: BrowserWindowOptions): void => {
  const partition = options.webPreferences?.partition;
  if (partition !== undefined && partition !== '') {
    throw unsupportedMember('webPreferences.partition');
  }
};

/** The creation options Electron applies to a new window, through its own setters. */
export const applyCreationOptions = (
  window: BrowserWindow,
  options: BrowserWindowOptions,
): void => {
  if (options.minWidth !== undefined || options.minHeight !== undefined) {
    window.setMinimumSize(options.minWidth ?? 0, options.minHeight ?? 0);
  }
  if (options.x !== undefined && options.y !== undefined) {
    window.setPosition(options.x, options.y);
  } else if (options.center === true) {
    window.center();
  }
  if (options.alwaysOnTop === true) {
    window.setAlwaysOnTop(true);
  }
  if (options.opacity !== undefined) {
    window.setOpacity(options.opacity);
  }
};

/** Options asking for a page Bunmaska never builds: said per window, never silently replaced. */
export const warnReplacedPreferences = (options: BrowserWindowOptions): void => {
  const preferences = options.webPreferences;
  if (preferences?.nodeIntegration === true) {
    log.warn(
      'webPreferences.nodeIntegration is ignored: pages never get require or Node in Bunmaska. ' +
        'Expose what the page needs from a preload with contextBridge.exposeInMainWorld',
    );
  }
  // Windows runs the preload in the page's own world, so there it already is not isolated.
  if (preferences?.contextIsolation === false && currentPlatform() !== 'windows') {
    log.warn(
      'webPreferences.contextIsolation: false is ignored: the preload runs in an isolated world, ' +
        'so the page cannot see what it puts on window. Use contextBridge.exposeInMainWorld',
    );
  }
};
