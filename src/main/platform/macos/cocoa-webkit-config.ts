import { createLogger } from '../../../common/logger';
import type { NativeProtocol, NativeWindowOptions } from '../native';
import { nsString } from './cocoa-foundation';
import {
  msgSendPtr,
  msgSendPtrPtr,
  msgSendPtrReturnsU8,
  msgSendU8,
} from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { createUrlSchemeHandler } from './cocoa-url-scheme-handler';
import { allowFileAccessFromFileUrls } from './cocoa-webkit';
import type { Handle } from './objc';

const log = createLogger('macos-backend');

/** Enable the inspector through the undocumented `developerExtrasEnabled` KVC key; best-effort. */
const enableDeveloperExtras = (preferences: Handle): void => {
  if (preferences === 0n) {
    return;
  }
  try {
    const rt = cocoa();
    const yes = msgSendU8(rt.classes.get('NSNumber'), rt.selectors.get('numberWithBool:'), 1);
    msgSendPtrPtr(
      preferences,
      rt.selectors.get('setValue:forKey:'),
      yes,
      nsString('developerExtrasEnabled'),
    );
  } catch (error) {
    log.warn('could not enable developer extras', error);
  }
};

/**
 * Put every `protocol.handle` scheme on `configuration`; WebKit only accepts
 * scheme handlers before the web view exists. `setURLSchemeHandler:` raises an
 * uncatchable NSInvalidArgumentException for a scheme WebKit serves itself:
 * protocol.handle rejects the known ones, and `handlesURLScheme:` catches any it misses.
 */
const registerCustomSchemes = (
  configuration: Handle,
  protocol: NativeProtocol | undefined,
): void => {
  if (protocol === undefined || protocol.schemes.length === 0) {
    return;
  }
  const rt = cocoa();
  const schemeHandler = createUrlSchemeHandler(protocol.dispatch).handle;
  for (const scheme of protocol.schemes) {
    // A popup's configuration already serves its opener's; a second handler raises too.
    const served = msgSendPtr(
      configuration,
      rt.selectors.get('urlSchemeHandlerForURLScheme:'),
      nsString(scheme),
    );
    if (served !== 0n) {
      continue;
    }
    const unsupported =
      msgSendPtrReturnsU8(
        rt.classes.get('WKWebView'),
        rt.selectors.get('handlesURLScheme:'),
        nsString(scheme),
      ) === 1;
    if (unsupported) {
      log.warn(`protocol.handle('${scheme}') is ignored on macOS: WebKit cannot intercept it`);
      continue;
    }
    msgSendPtrPtr(
      configuration,
      rt.selectors.get('setURLSchemeHandler:forURLScheme:'),
      schemeHandler,
      nsString(scheme),
    );
  }
};

/**
 * A +1 configuration for a new web view: a fresh one, or the one WebKit passed for a window.open
 * (`popup`, which the view must be built from) with a user content controller of its own.
 */
export const createConfiguration = (options: NativeWindowOptions, popup?: Handle): Handle => {
  const rt = cocoa();
  const configuration =
    popup === undefined
      ? rt.msgSend(
          rt.msgSend(rt.classes.get('WKWebViewConfiguration'), rt.selectors.get('alloc')),
          rt.selectors.get('init'),
        )
      : rt.msgSend(popup, rt.selectors.get('retain'));
  if (popup !== undefined) {
    // The opener's controller would hand the popup's page the opener's preload and bridge.
    const controller = rt.msgSend(
      rt.msgSend(rt.classes.get('WKUserContentController'), rt.selectors.get('alloc')),
      rt.selectors.get('init'),
    );
    msgSendPtr(configuration, rt.selectors.get('setUserContentController:'), controller);
    rt.msgSend(controller, rt.selectors.get('release'));
  }

  const preferences = rt.msgSend(configuration, rt.selectors.get('preferences'));
  enableDeveloperExtras(preferences);
  allowFileAccessFromFileUrls(preferences);

  registerCustomSchemes(configuration, options.protocol);
  return configuration;
};
