import { FFIType } from 'bun:ffi';
import type { NativePermissionRequest, NativeWindowOpenRequest } from '../native';
import { holdReply, makeOneShotBlock } from './cocoa-block';
import { buildAlert, buildOpenPanel } from './cocoa-dialog';
import { nsStringToString } from './cocoa-foundation';
import { msgSendPtrPtr, msgSendReturnsI64, msgSendReturnsU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { type RoutedObject, routedClass } from './cocoa-runtime-class';
import { readWindowOpen } from './cocoa-window-open';
import type { Handle } from './objc';

/**
 * Bridges `WKUIDelegate` to JS (D026): window.open and window.close, alert, confirm,
 * `<input type=file>`, the camera/microphone permission and the context menu. `prompt()` stays
 * unimplemented, so WebKit returns null, matching Electron's unsupported prompt.
 */

const NS_MODAL_RESPONSE_CANCEL = 0n;
const NS_MODAL_RESPONSE_OK = 1n;
const NS_ALERT_FIRST_BUTTON_RETURN = 1000n;

/** `WKPermissionDecision`: Prompt keeps WebKit's own dialog. */
const WK_PERMISSION_PROMPT = 0;
const WK_PERMISSION_GRANT = 1;
const WK_PERMISSION_DENY = 2;

/** `WKMediaCaptureType`: camera, microphone, both. */
const MEDIA_TYPES: ReadonlyArray<ReadonlyArray<'video' | 'audio'>> = [
  ['video'],
  ['audio'],
  ['video', 'audio'],
];

export type UIDelegateCallbacks = {
  /** The popup's web view, built from WebKit's `configuration` (it carries the opener), or nil. */
  readonly onWindowOpen: (
    request: Omit<NativeWindowOpenRequest, 'createWindow'>,
    configuration: Handle,
  ) => Handle;
  /** The page called `window.close()` and WebKit allowed it (a page opened by script, or one entry). */
  readonly onClose: () => void;
  readonly onPermissionRequest: (
    request: NativePermissionRequest,
    decide: (granted: boolean | undefined) => void,
  ) => void;
};

/**
 * Show `sheet` (+1, consumed) on the web view's window; with no window, `onEnd` gets cancel.
 * A hidden or minimized window's sheet could never be answered (a `show: false` window waiting
 * for ready-to-show), so there it runs app-modal, as Electron's dialogs do (electron#22671).
 */
const runSheet = (webView: Handle, sheet: Handle, onEnd: (response: bigint) => void): void => {
  const rt = cocoa();
  const release = (): void => {
    rt.msgSend(sheet, rt.selectors.get('release'));
  };
  const window = rt.msgSend(webView, rt.selectors.get('window'));
  if (window === 0n) {
    release();
    onEnd(NS_MODAL_RESPONSE_CANCEL);
    return;
  }
  const seen =
    msgSendReturnsU8(window, rt.selectors.get('isVisible')) === 1 &&
    msgSendReturnsU8(window, rt.selectors.get('isMiniaturized')) === 0;
  if (!seen) {
    const response = msgSendReturnsI64(sheet, rt.selectors.get('runModal'));
    release();
    onEnd(response);
    return;
  }
  const done = makeOneShotBlock(
    (response) => {
      onEnd(BigInt(response ?? 0));
      // AppKit is still inside the sheet's own method here; release on a later tick.
      setTimeout(release, 0);
    },
    [FFIType.i64],
  );
  msgSendPtrPtr(
    sheet,
    rt.selectors.get('beginSheetModalForWindow:completionHandler:'),
    window,
    done,
  );
};

const messageAlert = (message: Handle, buttons: string[]): Handle =>
  buildAlert({
    message: nsStringToString(message),
    detail: '',
    buttons,
    defaultId: -1,
    cancelId: buttons.length - 1,
  });

/** A `WKUIDelegate` (pass to `setUIDelegate:`) handing window-open and permissions to `callbacks`. */
export const createUIDelegate: (callbacks: UIDelegateCallbacks) => RoutedObject =
  routedClass<UIDelegateCallbacks>('BunmaskaUIDelegate', (callbacksOf) => [
    {
      selector: 'webView:createWebViewWithConfiguration:forNavigationAction:windowFeatures:',
      typeEncoding: '@@:@@@@',
      args: ['object', 'object', 'object', 'object'],
      returns: 'object',
      impl: (self, _cmd, _webView, configuration, navigationAction, windowFeatures) => {
        const handler = callbacksOf(self)?.onWindowOpen;
        // WebKit raises if the view returned was not built from `configuration`.
        return handler === undefined
          ? 0n
          : handler(readWindowOpen(navigationAction, windowFeatures), configuration);
      },
    },
    {
      selector: 'webViewDidClose:',
      typeEncoding: 'v@:@',
      args: ['object'],
      impl: (self) => callbacksOf(self)?.onClose(),
    },
    {
      // Private WKUIDelegate: Electron shows no context menu unless the app builds one, so nil
      // drops WebKit's own (Reload, Inspect Element); the page's contextmenu event still fires.
      selector: '_webView:contextMenu:forElement:',
      typeEncoding: '@@:@@@',
      args: ['object', 'object', 'object'],
      returns: 'object',
      impl: () => 0n,
    },
    {
      selector: 'webView:runJavaScriptAlertPanelWithMessage:initiatedByFrame:completionHandler:',
      typeEncoding: 'v@:@@@@?',
      args: ['object', 'object', 'object', 'object'],
      impl: (_self, _cmd, webView, message, _frame, completion) => {
        const reply = holdReply(completion, []);
        runSheet(webView, messageAlert(message, ['OK']), () => reply());
      },
    },
    {
      selector: 'webView:runJavaScriptConfirmPanelWithMessage:initiatedByFrame:completionHandler:',
      typeEncoding: 'v@:@@@@?',
      args: ['object', 'object', 'object', 'object'],
      impl: (_self, _cmd, webView, message, _frame, completion) => {
        const reply = holdReply(completion, [FFIType.u8]);
        runSheet(webView, messageAlert(message, ['OK', 'Cancel']), (response) =>
          reply(response === NS_ALERT_FIRST_BUTTON_RETURN ? 1 : 0),
        );
      },
    },
    {
      selector: 'webView:runOpenPanelWithParameters:initiatedByFrame:completionHandler:',
      typeEncoding: 'v@:@@@@?',
      args: ['object', 'object', 'object', 'object'],
      impl: (_self, _cmd, webView, parameters, _frame, completion) => {
        const rt = cocoa();
        const reply = holdReply(completion, [FFIType.u64]);
        const flag = (name: string): boolean =>
          msgSendReturnsU8(parameters, rt.selectors.get(name)) === 1;
        const panel = buildOpenPanel({
          canChooseFiles: true,
          canChooseDirectories: flag('allowsDirectories'),
          allowsMultipleSelection: flag('allowsMultipleSelection'),
          canCreateDirectories: false,
          defaultPath: '',
          extensions: [],
        });
        rt.msgSend(panel, rt.selectors.get('retain'));
        runSheet(webView, panel, (response) =>
          reply(
            response === NS_MODAL_RESPONSE_OK ? rt.msgSend(panel, rt.selectors.get('URLs')) : 0n,
          ),
        );
      },
    },
    {
      // macOS 12+. The capture type is an NSInteger, read through the u64 slot.
      selector:
        'webView:requestMediaCapturePermissionForOrigin:initiatedByFrame:type:decisionHandler:',
      typeEncoding: 'v@:@@@q@?',
      args: ['object', 'object', 'object', 'object', 'object'],
      impl: (self, _cmd, _webView, _origin, frame, type, decisionHandler) => {
        const reply = holdReply(decisionHandler, [FFIType.i64]);
        const ask = callbacksOf(self)?.onPermissionRequest;
        if (ask === undefined) {
          reply(WK_PERMISSION_PROMPT);
          return;
        }
        const rt = cocoa();
        const request = rt.msgSend(frame, rt.selectors.get('request'));
        const url = request === 0n ? 0n : rt.msgSend(request, rt.selectors.get('URL'));
        ask(
          {
            permission: 'media',
            requestingUrl:
              url === 0n
                ? ''
                : nsStringToString(rt.msgSend(url, rt.selectors.get('absoluteString'))),
            isMainFrame: msgSendReturnsU8(frame, rt.selectors.get('isMainFrame')) === 1,
            mediaTypes: MEDIA_TYPES[Number(type)] ?? ['video', 'audio'],
          },
          (granted) =>
            reply(
              granted === undefined
                ? WK_PERMISSION_PROMPT
                : granted
                  ? WK_PERMISSION_GRANT
                  : WK_PERMISSION_DENY,
            ),
        );
      },
    },
  ]);
