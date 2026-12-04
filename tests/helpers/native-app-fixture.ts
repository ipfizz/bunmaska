import { createNativeApplication } from '../../src/main/platform/index';
import type {
  NativeApplication,
  NativeWindow,
  NativeWindowOptions,
} from '../../src/main/platform/native';

/** A started native app on whichever engine the test env pins. */
export type NativeAppFixture = {
  readonly app: NativeApplication;
  /** Opens a window that {@link NativeAppFixture.stop} closes. */
  open(options: NativeWindowOptions): NativeWindow;
  /** Closes every window it opened, then quits: one bun process runs every file (X3-04). */
  stop(): void;
};

export const startNativeApp = (): NativeAppFixture => {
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
    stop: () => {
      for (const window of windows.splice(0)) {
        window.close();
      }
      app.quit();
    },
  };
};
