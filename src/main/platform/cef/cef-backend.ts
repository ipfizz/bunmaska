import { homedir } from 'node:os';
import { join } from 'node:path';
import { BunmaskaError, UnsupportedPlatformError } from '../../../common/errors';
import { createLogger } from '../../../common/logger';
import { currentPlatform } from '../../../common/platform';
import { createMacOSApplication } from '../macos/cocoa-backend';
import { startWindowDrag } from '../macos/cocoa-frameless-window';
import { contentSize } from '../macos/cocoa-window-geometry';
import { createMacOSWindow } from '../macos/cocoa-window-host';
import { withAutoreleasePool } from '../macos/cocoa-run-loop';
import { cocoa } from '../macos/cocoa-runtime';
import type { Handle } from '../macos/objc';
import type { NativeAppKit, NativeApplication, NativeWindow, NativeWindowOptions } from '../native';
import { ReadyLatch } from '../seam-state';
import { installCefApplicationClass } from './cef-app-class';
import { loadCef } from './cef-ffi';
import {
  cefLibraryPath,
  createCefBrowser,
  doCefWork,
  flushCookies,
  initializeCef,
} from './cef-runtime';
import type { PopupBuilder } from './cef-popup';
import { CefWebContents } from './cef-web-contents';

const log = createLogger('cef-backend');

const QUIT_CLOSE_TIMEOUT_MS = 2_000;

type BuiltWindow = {
  readonly window: NativeWindow;
  readonly contents: CefWebContents;
  readonly view: Handle;
  readonly width: number;
  readonly height: number;
};
const FLUSH_GRACE_MS = 200;

/**
 * The opt-in Blink engine (D048): CEF browsers inside the macOS backend's own NSWindows,
 * so every window, menu, tray, dialog and app operation is the OS backend's and only the
 * web contents are Chromium.
 */
class CefApplication implements NativeApplication {
  readonly #libDir: string;
  readonly #host: NativeApplication;
  readonly #live = new Set<CefWebContents>();
  readonly #ready = new ReadyLatch();
  #userDataPath = join(homedir(), '.bunmaska', 'blink-profile');
  #cefRunning = false;
  #started = false;
  #startError: unknown;
  readonly appKit?: NativeAppKit;

  constructor(libDir: string) {
    this.#libDir = libDir;
    this.#host = createMacOSApplication(() => {
      if (this.#cefRunning) {
        doCefWork();
      }
    });
    if (this.#host.appKit !== undefined) {
      this.appKit = this.#host.appKit;
    }
  }

  setUserDataPath(path: string): void {
    this.#userDataPath = path;
  }

  /** A failed start rethrows its error forever: cef_initialize cannot run twice in a process. */
  start(): void {
    if (this.#startError !== undefined) {
      throw this.#startError;
    }
    if (this.#started) {
      return;
    }
    this.#started = true;
    try {
      loadCef(cefLibraryPath(this.#libDir));
      installCefApplicationClass();
      this.#host.start();
      initializeCef({ libDir: this.#libDir, userDataPath: this.#userDataPath });
    } catch (error) {
      this.#startError = error;
      // A started pump keeps a process that has no engine alive, windowless, in the Dock.
      void this.#host.quit();
      // CEF has passed this launch's arguments to the running instance and wants it gone.
      if (error instanceof BunmaskaError && error.code === 'ERR_BLINK_ALREADY_RUNNING') {
        log.warn(error.message);
        process.exit(0);
      }
      throw error;
    }
    this.#cefRunning = true;
    this.#ready.markReady();
  }

  onReady(callback: () => void): void {
    this.#ready.onReady(callback);
  }

  onActivate(callback: (hasVisibleWindows: boolean) => void): void {
    this.#host.onActivate?.(callback);
  }

  onOpenUrl(callback: (url: string) => void): void {
    this.#host.onOpenUrl?.(callback);
  }

  onOpenFile(callback: (path: string) => void): void {
    this.#host.onOpenFile?.(callback);
  }

  onQuitRequest(callback: () => void): void {
    this.#host.onQuitRequest?.(callback);
  }

  showAboutPanel(about: { readonly name: string; readonly version: string }): void {
    this.#host.showAboutPanel?.(about);
  }

  createWindow(options: NativeWindowOptions): NativeWindow {
    const schemes = options.protocol?.schemes ?? [];
    if (schemes.length > 0) {
      // ponytail: needs the phase 2 native scheme-handler bridge in the glue (D048).
      log.warn(
        `protocol.handle schemes are not served by the Blink engine yet: ${schemes.join(', ')}`,
      );
    }
    return this.#window(options, false).window;
  }

  readonly #buildPopup: PopupBuilder = (options) => {
    const { window, contents, view, width, height } = this.#window(options, true);
    return {
      window,
      view,
      width,
      height,
      adopt: (browser) => contents.adopt(browser, false),
      abandon: () => contents.abandon(),
    };
  };

  /** An NSWindow around a CefWebContents; a popup's browser is CEF's to create, later. */
  #window(options: NativeWindowOptions, popup: boolean): BuiltWindow {
    const parts: { built?: Omit<BuiltWindow, 'window'> } = {};
    const window = withAutoreleasePool(() =>
      createMacOSWindow(options, (nsWindow, _options, requestClose) => {
        const rt = cocoa();
        const view = rt.msgSend(nsWindow, rt.selectors.get('contentView'));
        const { width, height } = contentSize(nsWindow);
        const contents = new CefWebContents(options, requestClose, this.#buildPopup, {
          popup,
          ...(options.frame === false ? { startDrag: () => startWindowDrag(nsWindow) } : {}),
        });
        this.#live.add(contents);
        void contents.closed.then(() => this.#live.delete(contents));
        if (!popup) {
          contents.adopt(createCefBrowser(view, width, height), true);
        }
        parts.built = { contents, view, width, height };
        // do_close returns 1: the browser is destroyed when CEF's host view deallocs with the
        // window, which needs the drain's rolling autorelease pool.
        return { contents, teardown: () => contents.close(), release: () => undefined };
      }),
    );
    if (parts.built === undefined) {
      throw new Error('the window was built without its web contents');
    }
    return { window, ...parts.built };
  }

  /** Close every browser and flush cookies while the pump still runs, then stop it. */
  async quit(): Promise<void> {
    if (this.#cefRunning) {
      const closing = [...this.#live].map((contents) => {
        contents.close();
        return contents.closed;
      });
      await Promise.race([Promise.all(closing), Bun.sleep(QUIT_CLOSE_TIMEOUT_MS)]);
      flushCookies();
      await Bun.sleep(FLUSH_GRACE_MS);
      // ponytail: no cef_shutdown - it blocks forever on a Mach wait under the Bun pump, so the
      // helpers exit with us and DOM storage can lose its last few seconds; fix with a symbolized CEF.
      this.#cefRunning = false;
    }
    await this.#host.quit();
  }
}

/** The Blink backend over the CEF engine in `libDir` (an installed engine's `lib/`). macOS only. */
export const createCefApplication = (libDir: string): NativeApplication => {
  if (currentPlatform() !== 'macos') {
    throw new UnsupportedPlatformError('The Blink (cef) engine runs on macOS only so far');
  }
  return new CefApplication(libDir);
};
