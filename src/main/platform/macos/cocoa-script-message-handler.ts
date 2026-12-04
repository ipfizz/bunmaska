import { nsStringToString } from './cocoa-foundation';
import { msgSendPtrReturnsU8, msgSendReturnsU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { type RoutedObject, routedClass } from './cocoa-runtime-class';

/**
 * A `WKScriptMessageHandler` (D021) passing each posted string body to `onEnvelope`; pass its
 * `handle` to `addScriptMessageHandler:contentWorld:name:`.
 */
export const createScriptMessageHandler: (
  onEnvelope: (envelopeJson: string) => void,
) => RoutedObject = routedClass<(envelopeJson: string) => void>(
  'BunmaskaScriptMessageHandler',
  (callbackOf) => [
    {
      selector: 'userContentController:didReceiveScriptMessage:',
      typeEncoding: 'v@:@@',
      args: ['object', 'object'],
      impl: (self, _cmd, _controller, message) => {
        const rt = cocoa();
        const callback = callbackOf(self);
        // Every bunmaska channel is main-frame only (Electron's nodeIntegrationInSubFrames: false).
        const frame = rt.msgSend(message, rt.selectors.get('frameInfo'));
        if (
          callback === undefined ||
          msgSendReturnsU8(frame, rt.selectors.get('isMainFrame')) !== 1
        ) {
          return;
        }
        const body = rt.msgSend(message, rt.selectors.get('body'));
        // Any page can post null/1/{}; UTF8String on a non-NSString is an uncatchable NSException.
        const isString = msgSendPtrReturnsU8(
          body,
          rt.selectors.get('isKindOfClass:'),
          rt.classes.get('NSString'),
        );
        if (isString === 1) {
          callback(nsStringToString(body));
        }
      },
    },
  ],
);
