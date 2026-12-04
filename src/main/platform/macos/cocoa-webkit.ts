import { createLogger } from '../../../common/logger';
import { nsString } from './cocoa-foundation';
import { msgSendPtr, msgSendPtrReturnsU8, msgSendU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import type { Handle } from './objc';

const log = createLogger('macos-webkit');

let loaded = false;

/**
 * Register WebKit's classes (`WKWebView` and friends); idempotent. Loaded via NSBundle
 * because Bun's dlopen needs a declared C symbol and WebKit's public API is ObjC only.
 */
export const loadWebKit = (): void => {
  if (loaded) {
    return;
  }
  const rt = cocoa();
  const path = nsString('/System/Library/Frameworks/WebKit.framework');
  const bundle = msgSendPtr(rt.classes.get('NSBundle'), rt.selectors.get('bundleWithPath:'), path);
  rt.msgSend(bundle, rt.selectors.get('load'));
  loaded = true;
};

/** Sends the BOOL `setter` to `preferences`; false, sending nothing, when this WebKit lacks it. */
export const setPreference = (preferences: Handle, setter: string, value: boolean): boolean => {
  const rt = cocoa();
  const selector = rt.selectors.get(setter);
  // An unknown selector raises an ObjC exception, which no JS try/catch can stop.
  const respondsTo = rt.selectors.get('respondsToSelector:');
  if (preferences === 0n || msgSendPtrReturnsU8(preferences, respondsTo, selector) === 0) {
    return false;
  }
  msgSendU8(preferences, selector, value ? 1 : 0);
  return true;
};

/**
 * Electron's default file:// privileges: a file page may load other file URLs (module scripts,
 * fetch, an untainted canvas). Universal access, which also lifts CORS for http, stays off.
 */
export const allowFileAccessFromFileUrls = (preferences: Handle): void => {
  if (!setPreference(preferences, '_setAllowFileAccessFromFileURLs:', true)) {
    log.warn('file:// pages cannot load other file URLs: this WebKit lacks the preference');
  }
};

/** The HTML Fullscreen API (`element.requestFullscreen()`): Electron allows it, WebKit defaults off. */
export const enableElementFullscreen = (preferences: Handle): void => {
  if (!setPreference(preferences, 'setElementFullscreenEnabled:', true)) {
    log.warn('requestFullscreen() is unavailable: this WebKit lacks element fullscreen');
  }
};

let committedUrl: string | undefined;

/**
 * The selector for the URL of the page a web view shows. `URL` names a navigation from its
 * start, while the old page still runs and sends IPC; `_committedURL` (SPI) does not.
 */
export const committedUrlSelector = (): string => {
  if (committedUrl === undefined) {
    const rt = cocoa();
    const responds = msgSendPtrReturnsU8(
      rt.classes.get('WKWebView'),
      rt.selectors.get('instancesRespondToSelector:'),
      rt.selectors.get('_committedURL'),
    );
    committedUrl = responds === 1 ? '_committedURL' : 'URL';
  }
  return committedUrl;
};
