import type { NativeWebContents, NativeWindow, NativeWindowOptions } from '../native';
import { framelessWindowClass } from './cocoa-frameless-window';
import { nsString } from './cocoa-foundation';
import {
  msgSendInitWithContentRect,
  msgSendPtr,
  msgSendRectU8,
  msgSendU8,
} from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import {
  type CocoaWindowStyle,
  computeWindowStyleMask,
  STANDARD_WINDOW_STYLE,
} from './cocoa-style-mask';
import { MacOSWindow } from './cocoa-window';
import { createWindowDelegate } from './cocoa-window-delegate';
import type { Handle } from './objc';

const NS_BACKING_STORE_BUFFERED = 2n;

/** The view a {@link createMacOSWindow} shell hosts, and how to take it down. */
export type MacOSViewHost = {
  readonly contents: NativeWebContents;
  /** Runs once AppKit committed to the close, before `closed`. */
  readonly teardown: () => void;
  /** Frees the view's natives a tick after the close, before the window's own release. */
  readonly release: () => void;
};

/** Builds the view inside a new NSWindow; `requestClose` is the page's `window.close()`. */
export type MacOSViewAttacher = (
  window: Handle,
  options: NativeWindowOptions,
  requestClose: () => void,
) => MacOSViewHost;

const styleFromOptions = (options: NativeWindowOptions): CocoaWindowStyle => ({
  ...STANDARD_WINDOW_STYLE,
  titled: options.frame !== false,
  resizable: options.resizable !== false,
});

/** An NSWindow (style, placement, delegate, close choreography) around the view `attach` builds. */
export const createMacOSWindow = (
  options: NativeWindowOptions,
  attach: MacOSViewAttacher,
): NativeWindow => {
  const rt = cocoa();
  const windowClass = options.frame === false ? framelessWindowClass() : rt.classes.get('NSWindow');
  const size: readonly [number, number, number, number] = [0, 0, options.width, options.height];
  const window = msgSendInitWithContentRect(
    rt.msgSend(windowClass, rt.selectors.get('alloc')),
    rt.selectors.get('initWithContentRect:styleMask:backing:defer:'),
    size,
    BigInt(computeWindowStyleMask(styleFromOptions(options))),
    NS_BACKING_STORE_BUFFERED,
    false,
  );
  // Electron's width and height are the frame's, title bar included, unless useContentSize.
  if (options.frame !== false && options.useContentSize !== true) {
    msgSendRectU8(window, rt.selectors.get('setFrame:display:'), size, false);
  }

  // releasedWhenClosed:YES (the default) frees the window under our handle on
  // close; releaseNative balances our +1 instead.
  msgSendU8(window, rt.selectors.get('setReleasedWhenClosed:'), 0);
  // Electron's default placement.
  rt.msgSend(window, rt.selectors.get('center'));

  // A request like the title-bar button's, a tick later: WebKit is still inside its delegate call.
  let closeTarget: MacOSWindow | undefined;
  const view = attach(window, options, () => setTimeout(() => closeTarget?.close(), 0));
  msgSendPtr(window, rt.selectors.get('setTitle:'), nsString(options.title));

  // Detach the delegate before releasing, so no late notification fires.
  const releaseNative = (): void => {
    msgSendPtr(window, rt.selectors.get('setDelegate:'), 0n);
    view.release();
    windowDelegate.dispose();
    cocoa().msgSend(window, rt.selectors.get('release'));
  };

  const nativeWindow = new MacOSWindow(window, view.contents, view.teardown, releaseNative);
  closeTarget = nativeWindow;

  const windowDelegate = createWindowDelegate({
    shouldClose: () => nativeWindow.shouldClose(),
    willClose: () => nativeWindow.willClose(),
    event: (type) => nativeWindow.emitEvent(type),
  });
  msgSendPtr(window, rt.selectors.get('setDelegate:'), windowDelegate.handle);

  if (options.fullscreen === true) {
    nativeWindow.setFullScreen(true);
  }
  if (options.show) {
    nativeWindow.show();
  }
  return nativeWindow;
};
