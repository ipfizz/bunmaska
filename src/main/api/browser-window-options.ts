export type WebPreferences = {
  /**
   * Script run before the page's own, in an isolated world (`contextIsolation: true`); expose
   * to the page with `contextBridge.exposeInMainWorld`. Windows has no isolated world yet: the
   * preload and `__bunmaska` are page-visible there, so treat loaded content as trusted.
   */
  readonly preload?: string;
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
};
