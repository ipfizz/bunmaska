import { createLogger } from '../../../common/logger';
import { isDevRestart } from '../../dev-reload';
import { AdaptiveBlockingPump } from '../../run-loop';
import type { NativeAppKit, NativeApplication, NativeWindow, NativeWindowOptions } from '../native';
import { ReadyLatch } from '../seam-state';
import * as cocoaApp from './cocoa-app';
import { createAppDelegate } from './cocoa-app-delegate';
import { nsString } from './cocoa-foundation';
import { msgSendPtr, msgSendPtr4, msgSendU8 } from './cocoa-msgsend-variants';
import { createMacOSDrain } from './cocoa-run-loop';
import { cocoa } from './cocoa-runtime';
import { loadWebKit } from './cocoa-webkit';
import { attachWebKitView } from './cocoa-webkit-view';
import { createMacOSWindow } from './cocoa-window-host';
import type { Handle } from './objc';

const log = createLogger('macos-backend');

/** `NSEventMaskAny` (NSUIntegerMax): dequeue every kind of AppKit event. */
const NS_EVENT_MASK_ANY: Handle = 0xffffffffffffffffn;
const DEQUEUE_YES: Handle = 1n;
/** Upper bound on events dispatched per pump tick, so a flood can't starve Bun. */
const APP_EVENT_BUDGET = 256;

class MacOSApplication implements NativeApplication {
  readonly #onDrain: (() => void) | undefined;
  #started = false;
  #app: Handle = 0n;
  #appDelegate: Handle = 0n;
  #pump: AdaptiveBlockingPump | undefined;
  readonly #ready = new ReadyLatch();
  #onActivate: ((hasVisibleWindows: boolean) => void) | undefined;
  #onOpenUrl: ((url: string) => void) | undefined;
  #onOpenFile: ((path: string) => void) | undefined;
  #onQuitRequest: (() => void) | undefined;
  /** What the app asked for, before ready too; start() would otherwise reset it. */
  #activationPolicy: 'regular' | 'accessory' | 'prohibited' = 'regular';
  // Cached arguments for the per-tick AppKit event pump.
  #nextEventSel: Handle = 0n;
  #sendEventSel: Handle = 0n;
  #distantPast: Handle = 0n;
  #eventPumpMode: Handle = 0n;

  constructor(onDrain?: () => void) {
    this.#onDrain = onDrain;
  }

  start(): void {
    if (this.#started) {
      return;
    }
    const rt = cocoa();
    loadWebKit();
    this.#app = rt.msgSend(rt.classes.get('NSApplication'), rt.selectors.get('sharedApplication'));
    // Install the application delegate (Dock-reopen → activate). NSApp holds its
    // delegate weakly, so the +1 from alloc/init (never released) keeps it alive.
    const delegate = createAppDelegate({
      activate: (hasVisibleWindows) => this.#onActivate?.(hasVisibleWindows),
      openUrl: (url) => this.#onOpenUrl?.(url),
      openFile: (path) => this.#onOpenFile?.(path),
      quitRequested: () => this.#onQuitRequest?.(),
    });
    this.#appDelegate = delegate.handle;
    msgSendPtr(this.#app, rt.selectors.get('setDelegate:'), this.#appDelegate);
    // An unbundled process starts prohibited (no Dock icon, no menu bar), so apply one.
    cocoaApp.setActivationPolicy(this.#activationPolicy);
    rt.msgSend(this.#app, rt.selectors.get('finishLaunching'));
    if (!isDevRestart()) {
      msgSendU8(this.#app, rt.selectors.get('activateIgnoringOtherApps:'), 1);
    }

    // The date and the mode string are autoreleased; retain them for the app's lifetime.
    this.#nextEventSel = rt.selectors.get('nextEventMatchingMask:untilDate:inMode:dequeue:');
    this.#sendEventSel = rt.selectors.get('sendEvent:');
    this.#distantPast = rt.msgSend(
      rt.msgSend(rt.classes.get('NSDate'), rt.selectors.get('distantPast')),
      rt.selectors.get('retain'),
    );
    this.#eventPumpMode = rt.msgSend(nsString('kCFRunLoopDefaultMode'), rt.selectors.get('retain'));

    this.#pump = new AdaptiveBlockingPump(
      createMacOSDrain(() => {
        this.#pumpAppEvents();
        this.#onDrain?.();
      }),
    );
    this.#pump.start();
    this.#started = true;
    log.info('application started');
    this.#ready.markReady();
  }

  /** Dispatch queued AppKit input events without blocking (untilDate: distantPast). */
  #pumpAppEvents(): void {
    if (this.#app === 0n) {
      return;
    }
    for (let i = 0; i < APP_EVENT_BUDGET; i += 1) {
      const event = msgSendPtr4(
        this.#app,
        this.#nextEventSel,
        NS_EVENT_MASK_ANY,
        this.#distantPast,
        this.#eventPumpMode,
        DEQUEUE_YES,
      );
      if (event === 0n) {
        break;
      }
      msgSendPtr(this.#app, this.#sendEventSel, event);
    }
  }

  onReady(callback: () => void): void {
    this.#ready.onReady(callback);
  }

  onActivate(callback: (hasVisibleWindows: boolean) => void): void {
    this.#onActivate = callback;
  }

  onOpenUrl(callback: (url: string) => void): void {
    this.#onOpenUrl = callback;
  }

  onOpenFile(callback: (path: string) => void): void {
    this.#onOpenFile = callback;
  }

  onQuitRequest(callback: () => void): void {
    this.#onQuitRequest = callback;
  }

  readonly appKit: NativeAppKit = {
    setActivationPolicy: (policy) => {
      this.#activationPolicy = policy;
      cocoaApp.setActivationPolicy(policy);
    },
    activationPolicy: cocoaApp.activationPolicy,
    hide: cocoaApp.hide,
    show: cocoaApp.show,
    isHidden: cocoaApp.isHidden,
    isActive: cocoaApp.isActive,
    setDockBadge: cocoaApp.setDockBadge,
    getDockBadge: cocoaApp.getDockBadge,
    bounceDock: cocoaApp.bounceDock,
  };

  showAboutPanel(): void {
    cocoaApp.showAboutPanel();
  }

  /** WKWebView's frozen default; no `applicationNameForUserAgent` is set. */
  defaultUserAgent(): string {
    return 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
  }

  createWindow(options: NativeWindowOptions): NativeWindow {
    return createMacOSWindow(options, attachWebKitView);
  }

  quit(): void {
    this.#pump?.stop();
    this.#pump = undefined;
    this.#started = false;
  }
}

/** Call `start()` before use. `onDrain` runs every pump tick, for an engine with its own loop. */
export const createMacOSApplication = (onDrain?: () => void): NativeApplication =>
  new MacOSApplication(onDrain);
