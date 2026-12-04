import { createLogger } from '../../common/logger';
import { nativeApp } from '../native-app';
import type {
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
  WindowOpenDisposition,
} from '../platform/native';
import type { BrowserWindow } from './browser-window';
import type { BrowserWindowOptions } from './browser-window-options';
import type { WebContents } from './web-contents';

const log = createLogger('web-contents');

export type Referrer = {
  readonly url: string;
  readonly policy:
    | 'default'
    | 'unsafe-url'
    | 'no-referrer-when-downgrade'
    | 'no-referrer'
    | 'origin'
    | 'strict-origin-when-cross-origin'
    | 'same-origin'
    | 'strict-origin';
};

export type PostBody = {
  readonly data: ReadonlyArray<
    | { readonly type: 'rawData'; readonly bytes: Buffer }
    | {
        readonly type: 'file';
        readonly filePath: string;
        readonly offset: number;
        readonly length: number;
        readonly modificationTime: number;
      }
  >;
  readonly contentType: string;
  readonly boundary?: string;
};

/** What a `setWindowOpenHandler` handler receives. */
export type HandlerDetails = {
  readonly url: string;
  /** Always `''`: WebKit keeps the name in the page (where it still names the window). */
  readonly frameName: string;
  /** The size and position the engine parsed (macOS); `''` elsewhere. */
  readonly features: string;
  readonly disposition: WindowOpenDisposition;
  /** The opener page's URL. */
  readonly referrer: Referrer;
  /** Never set: the engine posts a `target=_blank` form to the popup itself. */
  readonly postBody?: PostBody;
};

/** Electron's `WindowOpenHandlerResponse`. */
export type WindowOpenHandlerResult = {
  readonly action: 'allow' | 'deny';
  readonly overrideBrowserWindowOptions?: BrowserWindowOptions;
  /** Default `false`: the popup closes when its opener does. */
  readonly outlivesOpener?: boolean;
  /** Replaces `new BrowserWindow`: build one from `options`, return its webContents. */
  readonly createWindow?: (options: BrowserWindowOptions) => WebContents;
};

export type WindowOpenHandler = (details: HandlerDetails) => WindowOpenHandlerResult;

type Popup = {
  readonly create: (options: NativeWindowOptions) => NativeWindow;
  window?: BrowserWindow;
};

let newWindow: ((options: BrowserWindowOptions) => BrowserWindow) | undefined;
// Set only while a popup opens: the BrowserWindow built then hosts the engine's view.
let opening: Popup | undefined;

/** Installed by `browser-window-wiring.ts` so this module never imports the class (a cycle). @internal */
export const installChildWindowOpener = (
  create: (options: BrowserWindowOptions) => BrowserWindow,
): void => {
  newWindow = create;
};

/** A new BrowserWindow's native window: the engine's popup while one opens. @internal */
export const createNativeWindow = (
  window: BrowserWindow,
  options: NativeWindowOptions,
): NativeWindow => {
  const popup = opening;
  if (popup === undefined) {
    return nativeApp().createWindow(options);
  }
  opening = undefined;
  const native = popup.create(options);
  popup.window = window;
  return native;
};

const FEATURE_OPTIONS = new Map<string, 'x' | 'y' | 'width' | 'height'>([
  ['left', 'x'],
  ['top', 'y'],
  ['width', 'width'],
  ['height', 'height'],
]);

/** Electron's reading of a features string's size and position. */
const featureOptions = (features: string): BrowserWindowOptions => {
  const options: { x?: number; y?: number; width?: number; height?: number } = {};
  for (const pair of features.split(',')) {
    const [key = '', value = ''] = pair.split('=').map((part) => part.trim());
    const option = FEATURE_OPTIONS.get(key);
    const number = Number.parseInt(value, 10);
    if (option !== undefined && Number.isFinite(number)) {
      options[option] = number;
    }
  }
  return options;
};

/** Electron's reading of the answer: no handler allows, anything but an allow object denies. */
const decide = (
  handler: WindowOpenHandler | undefined,
  details: HandlerDetails,
): WindowOpenHandlerResult | undefined => {
  if (!handler) {
    return { action: 'allow' };
  }
  const result: unknown = handler(details);
  if (typeof result !== 'object' || result === null) {
    const got = result === null ? 'null' : `of type '${typeof result}'`;
    log.error(`The window open handler response must be an object, but was instead ${got}.`);
    return undefined;
  }
  const { action } = result as { readonly action?: unknown };
  if (action === 'allow') {
    return result as WindowOpenHandlerResult;
  }
  if (action !== 'deny') {
    log.error(
      "The window open handler response must be an object with an 'action' property of 'allow' or 'deny'.",
    );
  }
  return undefined;
};

/** Electron's convention, not the browser's: a popup goes when its opener's contents do. */
const closeWithOpener = (opener: WebContents, popup: BrowserWindow): void => {
  // A tick later: the opener's own close has yet to ask whether any window is left.
  const close = (): void => {
    setTimeout(() => {
      if (!popup.isDestroyed()) {
        popup.destroy();
      }
    }, 0);
  };
  opener.once('destroyed', close);
  popup.webContents.once('destroyed', () => opener.removeListener('destroyed', close));
};

const openPopup = (
  opener: WebContents,
  request: NativeWindowOpenRequest,
  details: HandlerDetails,
  result: WindowOpenHandlerResult,
): void => {
  const create = request.createWindow;
  const build = newWindow;
  if (create === undefined || build === undefined) {
    log.warn(`window.open is blocked: this engine cannot open a popup yet (${details.url})`);
    return;
  }
  const options = { ...featureOptions(details.features), ...result.overrideBrowserWindowOptions };
  const popup: Popup = { create };
  opening = popup;
  let contents: WebContents;
  try {
    contents =
      result.createWindow === undefined ? build(options).webContents : result.createWindow(options);
  } finally {
    opening = undefined;
  }
  const window = popup.window;
  if (window === undefined || window.webContents !== contents) {
    throw new Error(
      'Invalid webContents. Created window should be connected to webContents passed with options object.',
    );
  }
  if (result.outlivesOpener !== true) {
    closeWithOpener(opener, window);
  }
  if (result.createWindow === undefined) {
    const { url, frameName, referrer, disposition } = details;
    opener.emit('did-create-window', window, { url, frameName, options, referrer, disposition });
  }
};

/** `opener`'s answer to each window its page asks for, through `handler()` as Electron's. */
export const windowOpenCallback =
  (opener: WebContents, handler: () => WindowOpenHandler | undefined) =>
  (request: NativeWindowOpenRequest): void => {
    if (opener.isDestroyed()) {
      return;
    }
    try {
      const details: HandlerDetails = {
        url: request.url,
        frameName: '',
        features: request.features ?? '',
        disposition: request.disposition ?? 'foreground-tab',
        referrer: { url: opener.getURL(), policy: 'strict-origin-when-cross-origin' },
      };
      const result = decide(handler(), details);
      if (result !== undefined) {
        openPopup(opener, request, details, result);
      }
    } catch (error) {
      log.error('window.open failed', error);
    }
  };
