import { FFIType } from 'bun:ffi';
import type { NativeNavigationEvent } from '../native';
import { netErrorOf } from '../webkit-net-errors';
import { holdReply } from './cocoa-block';
import { nsString, nsStringToString } from './cocoa-foundation';
import { msgSendPtr, msgSendPtrReturnsU8, msgSendReturnsI64 } from './cocoa-msgsend-variants';
import { type NavigationPolicy, navigationPolicy, POLICY_ALLOW } from './cocoa-navigation-policy';
import { cocoa } from './cocoa-runtime';
import { type RoutedObject, routedClass } from './cocoa-runtime-class';
import type { Handle } from './objc';

type Routes = {
  readonly onNavigation: (event: NativeNavigationEvent) => void;
  readonly policy: NavigationPolicy;
};

/** The URL an NSError names as failing (`NSURLErrorFailingURLErrorKey`); `''` if none. */
const failingUrl = (error: Handle): string => {
  const rt = cocoa();
  const info = rt.msgSend(error, rt.selectors.get('userInfo'));
  const url =
    info === 0n
      ? 0n
      : msgSendPtr(info, rt.selectors.get('objectForKey:'), nsString('NSErrorFailingURLKey'));
  // Any value can sit under the key; absoluteString on a non-NSURL is an uncatchable NSException.
  const isUrl =
    url !== 0n &&
    msgSendPtrReturnsU8(url, rt.selectors.get('isKindOfClass:'), rt.classes.get('NSURL')) === 1;
  return isUrl ? nsStringToString(rt.msgSend(url, rt.selectors.get('absoluteString'))) : '';
};

const failEvent = (error: Handle): NativeNavigationEvent => {
  const rt = cocoa();
  const code = Number(msgSendReturnsI64(error, rt.selectors.get('code')));
  const domain = nsStringToString(rt.msgSend(error, rt.selectors.get('domain')));
  return {
    type: 'did-fail-load',
    errorCode: netErrorOf(domain, code),
    errorDescription: nsStringToString(rt.msgSend(error, rt.selectors.get('localizedDescription'))),
    url: failingUrl(error),
  };
};

const createDelegate = routedClass<Routes>('BunmaskaNavigationDelegate', (routesOf) => {
  /** The event sink for a delegate instance, if it is still registered. */
  const handlerOf = (self: Handle): ((event: NativeNavigationEvent) => void) | undefined =>
    routesOf(self)?.onNavigation;
  return [
    {
      selector: 'webView:decidePolicyForNavigationAction:decisionHandler:',
      typeEncoding: 'v@:@@@?',
      args: ['object', 'object', 'object'],
      impl: (self, _cmd, _webView, action, decisionHandler) => {
        const reply = holdReply(decisionHandler, [FFIType.i64]);
        let decision = POLICY_ALLOW;
        try {
          const policy = routesOf(self)?.policy;
          if (policy !== undefined) {
            decision = navigationPolicy(action, policy);
          }
        } finally {
          reply(decision);
        }
      },
    },
    {
      selector: 'webView:didStartProvisionalNavigation:',
      typeEncoding: 'v@:@@',
      args: ['object', 'object'],
      impl: (self, _cmd, webView) => {
        const handler = handlerOf(self);
        // The web view's URL names the navigation from its start (getURL reads the committed one).
        const url = cocoa().msgSend(webView, cocoa().selectors.get('URL'));
        const absolute =
          url === 0n ? 0n : cocoa().msgSend(url, cocoa().selectors.get('absoluteString'));
        handler?.({ type: 'did-start-navigation', url: nsStringToString(absolute) });
        handler?.({ type: 'did-start-loading' });
      },
    },
    {
      selector: 'webView:didCommitNavigation:',
      typeEncoding: 'v@:@@',
      args: ['object', 'object'],
      impl: (self) => handlerOf(self)?.({ type: 'did-navigate' }),
    },
    {
      selector: 'webView:didFinishNavigation:',
      typeEncoding: 'v@:@@',
      args: ['object', 'object'],
      impl: (self) => {
        const handler = handlerOf(self);
        handler?.({ type: 'did-finish-load' });
        handler?.({ type: 'did-stop-loading' });
      },
    },
    {
      selector: 'webView:didFailNavigation:withError:',
      typeEncoding: 'v@:@@@',
      args: ['object', 'object', 'object'],
      impl: (self, _cmd, _webView, _navigation, error) => {
        const handler = handlerOf(self);
        handler?.(failEvent(error));
        handler?.({ type: 'did-stop-loading' });
      },
    },
    {
      // Implemented, it also stops WebKit reloading the page itself: the app decides, as in Electron.
      selector: 'webViewWebContentProcessDidTerminate:',
      typeEncoding: 'v@:@',
      args: ['object'],
      impl: (self) => handlerOf(self)?.({ type: 'render-process-gone' }),
    },
    {
      selector: 'webView:didFailProvisionalNavigation:withError:',
      typeEncoding: 'v@:@@@',
      args: ['object', 'object', 'object'],
      impl: (self, _cmd, _webView, _navigation, error) => {
        const handler = handlerOf(self);
        handler?.(failEvent(error));
        handler?.({ type: 'did-stop-loading' });
      },
    },
  ];
});

/** A `WKNavigationDelegate` (pass to `setNavigationDelegate:`) routing events to `onNavigation`. */
export const createNavigationDelegate = (
  onNavigation: (event: NativeNavigationEvent) => void,
  policy: NavigationPolicy,
): RoutedObject => createDelegate({ onNavigation, policy });
