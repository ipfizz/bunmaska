import { createLogger } from '../../common/logger';
import type { BrowserWindowOptions } from './browser-window-options';

const log = createLogger('web-contents');

/** What a `setWindowOpenHandler` handler receives. */
export type HandlerDetails = { readonly url: string };

export type WindowOpenHandlerResult = {
  readonly action: 'allow' | 'deny';
  readonly overrideBrowserWindowOptions?: BrowserWindowOptions;
};

export type ChildWindowOpener = (url: string, options?: BrowserWindowOptions) => void;

let childWindowOpener: ChildWindowOpener | undefined;

/** Installed by `browser-window.ts` so this module never imports the class (a cycle). @internal */
export const installChildWindowOpener = (opener: ChildWindowOpener): void => {
  childWindowOpener = opener;
};

/** @internal */
export const setChildWindowOpenerForTesting = (opener: ChildWindowOpener | undefined): void => {
  childWindowOpener = opener;
};

/** The native window-open callback for `handler`: `allow` opens a sibling BrowserWindow. */
export const windowOpenCallback =
  (handler: (details: HandlerDetails) => WindowOpenHandlerResult) =>
  (url: string): void => {
    let result: WindowOpenHandlerResult;
    try {
      result = handler({ url });
    } catch (error) {
      log.error('setWindowOpenHandler threw', error);
      return;
    }
    if (result?.action !== 'allow') {
      return;
    }
    if (childWindowOpener === undefined) {
      log.warn('setWindowOpenHandler { action: "allow" } is not yet supported; window blocked');
      return;
    }
    childWindowOpener(url, result.overrideBrowserWindowOptions);
  };
