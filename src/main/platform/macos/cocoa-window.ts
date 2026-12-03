import { isDevRestart } from '../../dev-reload';
import type { NativeWebContents, NativeWindow, Rect, WindowEventType } from '../native';
import { Listeners } from '../seam-state';
import { nsString, nsStringToString } from './cocoa-foundation';
import { cancelMenuTracking, popUpMenu } from './cocoa-menu';
import {
  msgSendF64,
  msgSendI64,
  msgSendPtr,
  msgSendReturnsI64,
  msgSendReturnsU8,
  msgSendSize,
  msgSendU8,
} from './cocoa-msgsend-variants';
import { cocoa } from './cocoa-runtime';
import { contentSize, readFrame, writeFrame } from './cocoa-window-geometry';
import type { Handle } from './objc';

/** `NSWindowStyleMaskFullScreen` (1 << 14). */
const NS_FULLSCREEN_STYLE_MASK = 16384n;
/** `NSWindowStyleMaskResizable` (1 << 3). */
const NS_RESIZABLE_STYLE_MASK = 8n;
/** `NSFloatingWindowLevel`. */
const NS_FLOATING_WINDOW_LEVEL = 3n;

export class MacOSWindow implements NativeWindow {
  #window: Handle;
  readonly #contents: NativeWebContents;
  readonly #teardown: () => void;
  readonly #releaseNative: () => void;
  #tornDown = false;
  readonly #closedListeners = new Listeners<void>();
  #onClose: (() => boolean) | undefined;
  #activePopupMenu: Handle = 0n;
  #zoomed = false;
  readonly #eventHandlers = new Map<WindowEventType, () => void>();

  constructor(
    window: Handle,
    contents: NativeWebContents,
    teardown: () => void,
    releaseNative: () => void,
  ) {
    this.#window = window;
    this.#contents = contents;
    this.#teardown = teardown;
    this.#releaseNative = releaseNative;
  }

  get webContents(): NativeWebContents {
    return this.#contents;
  }

  /** @internal `windowShouldClose:` hook; true vetoes the close. */
  shouldClose(): boolean {
    return this.#onClose?.() === true;
  }

  /**
   * @internal `windowWillClose:` hook, reached on every AppKit close path
   * (title-bar button, performClose:, -close). Tears down before any listener
   * runs, so nothing touches the web view after it.
   */
  willClose(): void {
    if (this.#tornDown) {
      return;
    }
    this.#tornDown = true;
    // Messaging nil is a no-op, so every later call is safe once the window is released.
    this.#window = 0n;
    // Release our +1s a tick later: AppKit's -close is still on the stack here.
    // Scheduled first, so a throwing listener cannot skip it.
    setTimeout(this.#releaseNative, 0);
    this.#teardown();
    this.#closedListeners.emit();
  }

  /** @internal Surface a non-preventable lifecycle event. Called by the delegate. */
  emitEvent(type: WindowEventType): void {
    if (this.#tornDown) {
      return;
    }
    // AppKit posts no zoom notification, so maximize/unmaximize are derived by
    // diffing isZoomed across resizes - the only hook that fires on both.
    if (type === 'resize') {
      const zoomed = this.isMaximized();
      if (zoomed !== this.#zoomed) {
        this.#zoomed = zoomed;
        this.emitEvent(zoomed ? 'maximize' : 'unmaximize');
      }
    }
    this.#eventHandlers.get(type)?.();
  }

  setTitle(title: string): void {
    msgSendPtr(this.#window, cocoa().selectors.get('setTitle:'), nsString(title));
  }

  getTitle(): string {
    return nsStringToString(cocoa().msgSend(this.#window, cocoa().selectors.get('title')));
  }

  #frame(): Rect {
    return this.#tornDown ? { x: 0, y: 0, width: 0, height: 0 } : readFrame(this.#window);
  }

  setSize(width: number, height: number): void {
    // Electron's setSize is the WINDOW (frame) size; keep the top-left anchored.
    const current = this.#frame();
    writeFrame(this.#window, { x: current.x, y: current.y, width, height });
  }

  setPosition(x: number, y: number): void {
    const current = this.#frame();
    writeFrame(this.#window, { x, y, width: current.width, height: current.height });
  }

  setBounds(bounds: Rect): void {
    writeFrame(this.#window, bounds);
  }

  getBounds(): Rect {
    return this.#frame();
  }

  setResizable(resizable: boolean): void {
    const mask = msgSendReturnsI64(this.#window, cocoa().selectors.get('styleMask'));
    const next = resizable ? mask | NS_RESIZABLE_STYLE_MASK : mask & ~NS_RESIZABLE_STYLE_MASK;
    msgSendI64(this.#window, cocoa().selectors.get('setStyleMask:'), next);
  }

  setOpacity(opacity: number): void {
    msgSendF64(this.#window, cocoa().selectors.get('setAlphaValue:'), opacity);
  }

  setMinimumSize(width: number, height: number): void {
    // NSSize shares the NSPoint/NSSize 2-double ABI used by msgSendSize.
    msgSendSize(this.#window, cocoa().selectors.get('setMinSize:'), width, height);
  }

  center(): void {
    cocoa().msgSend(this.#window, cocoa().selectors.get('center'));
  }

  show(): void {
    if (this.#tornDown) {
      return;
    }
    const rt = cocoa();
    if (isDevRestart()) {
      // A dev respawn orders the window in behind the editor instead of on top.
      msgSendPtr(this.#window, rt.selectors.get('orderFront:'), 0n);
    } else {
      msgSendPtr(this.#window, rt.selectors.get('makeKeyAndOrderFront:'), 0n);
      const app = rt.msgSend(
        rt.classes.get('NSApplication'),
        rt.selectors.get('sharedApplication'),
      );
      msgSendU8(app, rt.selectors.get('activateIgnoringOtherApps:'), 1);
    }
    // AppKit has no windowDidShow: notification; focus arrives via windowDidBecomeMain:.
    this.emitEvent('show');
  }

  hide(): void {
    msgSendPtr(this.#window, cocoa().selectors.get('orderOut:'), 0n);
    this.emitEvent('hide');
  }

  isVisible(): boolean {
    return msgSendReturnsU8(this.#window, cocoa().selectors.get('isVisible')) === 1;
  }

  nativeHandle(): bigint {
    return this.#window;
  }

  focus(): void {
    // Electron: a no-op while hidden, and activates the app only when none is active.
    if (!this.isVisible()) {
      return;
    }
    const rt = cocoa();
    const app = rt.msgSend(rt.classes.get('NSApplication'), rt.selectors.get('sharedApplication'));
    msgSendU8(app, rt.selectors.get('activateIgnoringOtherApps:'), 0);
    msgSendPtr(this.#window, rt.selectors.get('makeKeyAndOrderFront:'), 0n);
  }

  minimize(): void {
    msgSendPtr(this.#window, cocoa().selectors.get('miniaturize:'), 0n);
  }

  maximize(): void {
    if (!this.isMaximized()) {
      msgSendPtr(this.#window, cocoa().selectors.get('zoom:'), 0n);
    }
  }

  unmaximize(): void {
    if (this.isMaximized()) {
      msgSendPtr(this.#window, cocoa().selectors.get('zoom:'), 0n);
    }
  }

  isMaximized(): boolean {
    return msgSendReturnsU8(this.#window, cocoa().selectors.get('isZoomed')) === 1;
  }

  isMinimized(): boolean {
    return msgSendReturnsU8(this.#window, cocoa().selectors.get('isMiniaturized')) === 1;
  }

  restore(): void {
    msgSendPtr(this.#window, cocoa().selectors.get('deminiaturize:'), 0n);
  }

  isFocused(): boolean {
    return msgSendReturnsU8(this.#window, cocoa().selectors.get('isKeyWindow')) === 1;
  }

  isFullScreen(): boolean {
    const styleMask = msgSendReturnsI64(this.#window, cocoa().selectors.get('styleMask'));
    return (styleMask & NS_FULLSCREEN_STYLE_MASK) !== 0n;
  }

  setFullScreen(flag: boolean): void {
    if (flag !== this.isFullScreen()) {
      msgSendPtr(this.#window, cocoa().selectors.get('toggleFullScreen:'), 0n);
    }
  }

  setAlwaysOnTop(flag: boolean): void {
    msgSendI64(
      this.#window,
      cocoa().selectors.get('setLevel:'),
      flag ? NS_FLOATING_WINDOW_LEVEL : 0n,
    );
  }

  /** performClose: does nothing under a sheet (Electron ends it too); a page dialog answers cancel. */
  #endAttachedSheet(): void {
    const sheet = cocoa().msgSend(this.#window, cocoa().selectors.get('attachedSheet'));
    if (sheet !== 0n) {
      msgSendPtr(this.#window, cocoa().selectors.get('endSheet:'), sheet);
    }
  }

  close(): void {
    if (this.#tornDown) {
      return;
    }
    this.#endAttachedSheet();
    // performClose: asks windowShouldClose: (the veto) like the title-bar button;
    // -close would skip it. willClose() owns the teardown.
    msgSendPtr(this.#window, cocoa().selectors.get('performClose:'), 0n);
  }

  destroy(): void {
    if (this.#tornDown) {
      return;
    }
    this.#endAttachedSheet();
    // -close skips windowShouldClose:, so the veto cannot stop it.
    cocoa().msgSend(this.#window, cocoa().selectors.get('close'));
  }

  onClosed(callback: () => void): void {
    this.#closedListeners.add(callback);
  }

  onClose(callback: () => boolean): void {
    this.#onClose = callback;
  }

  onWindowEvent(type: WindowEventType, callback: () => void): void {
    this.#eventHandlers.set(type, callback);
  }

  popupMenu(menuHandle: bigint, x: number, y: number): void {
    const view = cocoa().msgSend(this.#window, cocoa().selectors.get('contentView'));
    if (view === 0n) {
      return;
    }
    // The content view is not flipped (its y grows upward), while (x, y) is from its top-left.
    const flipped = msgSendReturnsU8(view, cocoa().selectors.get('isFlipped')) === 1;
    const viewY = flipped ? y : contentSize(this.#window).height - y;
    this.#activePopupMenu = menuHandle;
    try {
      popUpMenu(menuHandle, view, x, viewY); // BLOCKS until the user picks an item or dismisses.
    } finally {
      this.#activePopupMenu = 0n;
    }
  }

  closePopupMenu(): void {
    if (this.#activePopupMenu !== 0n) {
      cancelMenuTracking(this.#activePopupMenu);
    }
  }
}
