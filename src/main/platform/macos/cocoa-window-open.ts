import type { NativeWindowOpenRequest, WindowOpenDisposition } from '../native';
import { nsStringToString } from './cocoa-foundation';
import { msgSendPtrReturnsU8, msgSendReturnsI64, msgSendReturnsU8 } from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import type { Handle } from './objc';

/** `NSEventModifierFlagShift` and `NSEventModifierFlagCommand`. */
const SHIFT = 1n << 17n;
const COMMAND = 1n << 20n;

/** `WKWindowFeatures` getters (NSNumber, nil when the page left them out) by Electron's key. */
const GEOMETRY = [
  ['left', 'x'],
  ['top', 'y'],
  ['width', 'width'],
  ['height', 'height'],
] as const;

// Messaging an unknown selector raises an ObjC exception, which no JS try/catch can stop.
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

const featuresOf = (windowFeatures: Handle): string => {
  const rt = cocoa();
  return GEOMETRY.flatMap(([key, selector]) => {
    const value =
      windowFeatures === 0n ? 0n : rt.msgSend(windowFeatures, rt.selectors.get(selector));
    return value === 0n
      ? []
      : [`${key}=${msgSendReturnsI64(value, rt.selectors.get('integerValue'))}`];
  }).join(',');
};

/** Chromium's choice, as Electron reports it: modifier clicks, then a popup-shaped `window.open`. */
const dispositionOf = (
  action: Handle,
  windowFeatures: Handle,
  features: string,
): WindowOpenDisposition => {
  const flags = msgSendReturnsI64(action, cocoa().selectors.get('modifierFlags'));
  if ((flags & COMMAND) !== 0n) {
    return (flags & SHIFT) !== 0n ? 'foreground-tab' : 'background-tab';
  }
  if ((flags & SHIFT) !== 0n) {
    return 'new-window';
  }
  // `_wantsPopup` (SPI) applies the HTML rules for a popup; without it, any geometry asks for one.
  const popup = responds(windowFeatures, '_wantsPopup')
    ? msgSendReturnsU8(windowFeatures, cocoa().selectors.get('_wantsPopup')) === 1
    : features !== '';
  return popup ? 'new-window' : 'foreground-tab';
};

/** What WebKit tells `createWebViewWithConfiguration:` about the window the page asks for. */
export const readWindowOpen = (
  action: Handle,
  windowFeatures: Handle,
): Omit<NativeWindowOpenRequest, 'createWindow'> => {
  const rt = cocoa();
  const request = rt.msgSend(action, rt.selectors.get('request'));
  const url = request === 0n ? 0n : rt.msgSend(request, rt.selectors.get('URL'));
  const features = featuresOf(windowFeatures);
  return {
    url: url === 0n ? '' : nsStringToString(rt.msgSend(url, rt.selectors.get('absoluteString'))),
    features,
    disposition: dispositionOf(action, windowFeatures, features),
  };
};
