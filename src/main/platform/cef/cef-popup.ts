import { FFIType, type Pointer, read, toArrayBuffer } from 'bun:ffi';
import { msgSendPtrReturnsU8 } from '../macos/cocoa-msgsend-variants';
import { cocoa } from '../macos/cocoa-runtime';
import type { Handle } from '../macos/objc';
import type {
  NativeWindow,
  NativeWindowOpenRequest,
  NativeWindowOptions,
  WindowOpenDisposition,
} from '../native';
import { askWindowOpen } from '../seam-state';
import type { PopupRequest } from './cef-client';
import {
  BROWSER,
  callMethod,
  HOST,
  POPUP_FEATURES,
  RUNTIME_STYLE_ALLOY,
  release,
  SIZE,
  setPtr,
  toAddress,
  WINDOW_INFO,
} from './cef-ffi';

/** `cef_window_open_disposition_t` by Electron's name for it. */
const DISPOSITIONS = new Map<number, WindowOpenDisposition>([
  [1, 'default'],
  [3, 'foreground-tab'],
  [4, 'background-tab'],
  [5, 'new-window'],
  [6, 'new-window'],
]);

export const dispositionOf = (disposition: number): WindowOpenDisposition =>
  DISPOSITIONS.get(disposition) ?? 'other';

const FEATURES = [
  ['left', POPUP_FEATURES.x, POPUP_FEATURES.xSet],
  ['top', POPUP_FEATURES.y, POPUP_FEATURES.ySet],
  ['width', POPUP_FEATURES.width, POPUP_FEATURES.widthSet],
  ['height', POPUP_FEATURES.height, POPUP_FEATURES.heightSet],
] as const;

/** A `cef_popup_features_t` as the `features` string the seam carries (only what was set). */
export const popupFeatures = (at: number): string =>
  at === 0
    ? ''
    : FEATURES.filter(([, , isSet]) => read.i32(at as Pointer, isSet) !== 0)
        .map(([key, value]) => `${key}=${read.i32(at as Pointer, value)}`)
        .join(',');

/** Has CEF build the popup's browser inside `view`, an Alloy one like its opener. */
export const hostPopupIn = (windowInfo: number, view: Handle, width: number, height: number) => {
  const info = Buffer.from(toArrayBuffer(windowInfo as Pointer, 0, SIZE.windowInfo));
  info.writeInt32LE(0, WINDOW_INFO.bounds);
  info.writeInt32LE(0, WINDOW_INFO.bounds + 4);
  info.writeInt32LE(width, WINDOW_INFO.bounds + 8);
  info.writeInt32LE(height, WINDOW_INFO.bounds + 12);
  setPtr(info, WINDOW_INFO.parentView, view);
  info.writeInt32LE(RUNTIME_STYLE_ALLOY, WINDOW_INFO.runtimeStyle);
};

type PendingPopup = {
  readonly opener: number;
  readonly popupId: number;
  readonly view: Handle;
  /** Takes over CEF's reference to the popup's browser. */
  readonly adopt: (browser: number) => void;
  readonly abort: () => void;
};

const pending: PendingPopup[] = [];

/**
 * A popup allowed in on_before_popup, until CEF creates its browser in `view`. The view is kept:
 * CEF holds only its raw pointer meanwhile, and the app may close the window before then.
 */
export const expectPopup = (popup: PendingPopup): void => {
  const rt = cocoa();
  rt.msgSend(popup.view, rt.selectors.get('retain'));
  pending.push(popup);
};

const settle = (popup: PendingPopup): void => {
  pending.splice(pending.indexOf(popup), 1);
  const rt = cocoa();
  rt.msgSend(popup.view, rt.selectors.get('release'));
};

/**
 * on_after_created, for every browser: one CEF made for a pending popup goes to it, matched by
 * the view CEF put it in (a DevTools window's handle is an NSWindow, never such a view).
 */
export const popupCreated = (browser: number): void => {
  const rt = cocoa();
  const host = toAddress(callMethod(browser, BROWSER.getHost, [], FFIType.ptr));
  const handle = BigInt(toAddress(callMethod(host, HOST.getWindowHandle, [], FFIType.ptr)));
  release(host);
  const superview = rt.selectors.get('superview');
  const parent =
    handle !== 0n &&
    msgSendPtrReturnsU8(handle, rt.selectors.get('respondsToSelector:'), superview) === 1
      ? rt.msgSend(handle, superview)
      : 0n;
  const popup = pending.find((candidate) => parent !== 0n && candidate.view === parent);
  if (popup === undefined) {
    release(browser);
    return;
  }
  settle(popup);
  popup.adopt(browser);
};

/** on_before_popup_aborted: CEF gave up on a popup it was allowed to create. */
export const popupAborted = (opener: number, popupId: number): void => {
  const popup = pending.find(
    (candidate) => candidate.opener === opener && candidate.popupId === popupId,
  );
  if (popup !== undefined) {
    settle(popup);
    popup.abort();
  }
};

/** A popup's window, built while its window.open is asked; CEF creates the browser in `view`. */
export type BuiltPopup = {
  readonly window: NativeWindow;
  readonly view: Handle;
  readonly width: number;
  readonly height: number;
  /** Takes over CEF's reference to the popup's browser. */
  readonly adopt: (browser: number) => void;
  /** CEF gave up on the popup. */
  readonly abandon: () => void;
};

export type PopupBuilder = (options: NativeWindowOptions) => BuiltPopup;

/** on_before_popup: the page's window.open through the app's handler; `true` lets CEF go on. */
export const allowPopup = (
  request: PopupRequest,
  opener: number,
  ask: ((request: NativeWindowOpenRequest) => void) | undefined,
  build: PopupBuilder,
): boolean => {
  let built: BuiltPopup | undefined;
  const view = askWindowOpen(
    ask,
    { url: request.url, features: request.features, disposition: request.disposition },
    (options) => {
      built = build(options);
      return { window: built.window, view: built.view };
    },
  );
  if (view === undefined || built === undefined) {
    return false;
  }
  const popup = built;
  try {
    hostPopupIn(request.windowInfo, popup.view, popup.width, popup.height);
    expectPopup({
      opener,
      popupId: request.popupId,
      view: popup.view,
      adopt: popup.adopt,
      abort: () => {
        popup.abandon();
        popup.window.destroy();
      },
    });
  } catch (error) {
    popup.window.destroy();
    throw error;
  }
  return true;
};
