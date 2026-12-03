import { createLogger } from '../../../common/logger';
import { msgSendPtrReturnsU8, msgSendU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import type { Handle } from './objc';

// The Web Inspector is private WebKit API. An unknown selector raises an Objective-C exception,
// which no JS try/catch can stop (the process aborts), so every call asks respondsToSelector: first.

const log = createLogger('macos-inspector');

const responds = (object: Handle, selector: string): boolean => {
  const rt = cocoa();
  return (
    object !== 0n &&
    msgSendPtrReturnsU8(
      object,
      rt.selectors.get('respondsToSelector:'),
      rt.selectors.get(selector),
    ) === 1
  );
};

/** `-[WKWebView _inspector]`, or nil when this WebKit has none. */
const inspectorOf = (webview: Handle): Handle =>
  responds(webview, '_inspector')
    ? cocoa().msgSend(webview, cocoa().selectors.get('_inspector'))
    : 0n;

/**
 * Shows the inspector. Developer extras stay off until this first call, so a page's context menu
 * never offers Inspect Element; the inspector cannot connect without them.
 */
export const showInspector = (webview: Handle): void => {
  const rt = cocoa();
  // The configuration is a copy, but it shares the live preferences object.
  const preferences = rt.msgSend(
    rt.msgSend(webview, rt.selectors.get('configuration')),
    rt.selectors.get('preferences'),
  );
  const inspector = inspectorOf(webview);
  if (!responds(preferences, '_setDeveloperExtrasEnabled:') || !responds(inspector, 'show')) {
    log.warn('openDevTools does nothing: this WebKit has no Web Inspector API');
    return;
  }
  msgSendU8(preferences, rt.selectors.get('_setDeveloperExtrasEnabled:'), 1);
  rt.msgSend(inspector, rt.selectors.get('show'));
};

export const closeInspector = (webview: Handle): void => {
  const inspector = inspectorOf(webview);
  if (responds(inspector, 'close')) {
    cocoa().msgSend(inspector, cocoa().selectors.get('close'));
  }
};
