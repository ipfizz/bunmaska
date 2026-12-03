import type { Point } from '../platform/services';
import type { BrowserWindow } from './browser-window';
import type { NativeImage } from './native-image';
import type { Session } from './session';

export type WebPreferences = {
  /**
   * Script run before the page's own, in an isolated world (`contextIsolation: true`); expose
   * to the page with `contextBridge.exposeInMainWorld`. Windows has no isolated world yet: the
   * preload and `__bunmaska` are page-visible there, so treat loaded content as trusted.
   */
  readonly preload?: string;
} & IgnoredWebPreferences;

/** Electron's keys Bunmaska ignores, typed so Electron code compiles: WebKit decides these. */
type IgnoredWebPreferences = {
  readonly contextIsolation?: boolean;
  readonly nodeIntegration?: boolean;
  readonly nodeIntegrationInWorker?: boolean;
  readonly nodeIntegrationInSubFrames?: boolean;
  readonly sandbox?: boolean;
  readonly session?: Session;
  /** Only `''`, the default session: Bunmaska has one, so a named partition throws. */
  readonly partition?: string;
  readonly devTools?: boolean;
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
  readonly width?: number;
  readonly height?: number;
  readonly title?: string;
  /** Defaults to `true`. */
  readonly show?: boolean;
  /** Defaults to `true`. */
  readonly resizable?: boolean;
  /** `false` opens a frameless window. Defaults to `true`. */
  readonly frame?: boolean;
  /** Defaults to `false`. */
  readonly fullscreen?: boolean;
  /** Linux and Windows: start with the menu bar hidden; Alt does not reveal it. */
  readonly autoHideMenuBar?: boolean;
  readonly webPreferences?: WebPreferences;
} & IgnoredWindowOptions;

/** Electron's keys Bunmaska ignores, typed so Electron code compiles; the docs list each one. */
type IgnoredWindowOptions = {
  readonly useContentSize?: boolean;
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
