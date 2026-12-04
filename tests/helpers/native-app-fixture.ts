import { currentPlatform } from '../../src/common/platform';
import { decodeEnvelope } from '../../src/main/ipc/ipc-protocol';
import { createNativeApplication } from '../../src/main/platform/index';
import type {
  NativeApplication,
  NativeWebContents,
  NativeWindow,
  NativeWindowOptions,
} from '../../src/main/platform/native';
import { pump, withDeadline } from './pump';
import { requireGtkDisplay } from './require-gtk-display';

/** A started native app on whichever engine the test env pins. */
export type NativeAppFixture = {
  readonly app: NativeApplication;
  /** Opens a window that {@link NativeAppFixture.stop} closes. */
  open(options: NativeWindowOptions): NativeWindow;
  /** Closes every window it opened, then quits: one bun process runs every file (X3-04). */
  stop(): Promise<void>;
};

export const startNativeApp = (): NativeAppFixture => {
  if (currentPlatform() === 'linux') {
    requireGtkDisplay();
  }
  const app = createNativeApplication();
  app.start();
  const windows: NativeWindow[] = [];
  return {
    app,
    open: (options) => {
      const window = app.createWindow(options);
      windows.push(window);
      return window;
    },
    stop: async () => {
      for (const window of windows.splice(0)) {
        window.close();
      }
      await pump(100);
      app.quit();
    },
  };
};

/** Loads `html` and waits for its did-finish-load: a cold WebKitGTK under Xvfb takes seconds. */
export const loadHtml = (contents: NativeWebContents, html: string, ms = 20000): Promise<void> =>
  withDeadline(
    new Promise<void>((resolve) => {
      contents.onNavigation((event) => {
        if (event.type === 'did-finish-load') {
          resolve();
        }
      });
      contents.loadHTML(html, 'about:blank');
    }),
    ms,
    'the page load',
  );

/** The arguments of the first `send` envelope on `channel` among the renderer's `received` JSON. */
export const sentOn = (received: readonly string[], channel: string): unknown[] | undefined => {
  for (const json of received) {
    const envelope = decodeEnvelope(json);
    if (envelope.kind === 'send' && envelope.channel === channel) {
      return [...envelope.args];
    }
  }
  return undefined;
};
