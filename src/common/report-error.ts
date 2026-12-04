/**
 * For a native callback's catch: rethrow on a clean stack so `uncaughtException` handlers (the
 * app's, else Electron's default error box) see a listener's throw instead of it vanishing.
 */
const rethrowOnCleanStack = (error: unknown): void => {
  queueMicrotask(() => {
    throw error;
  });
};

let reporter = rethrowOnCleanStack;

export const reportCallbackError = (error: unknown): void => {
  reporter(error);
};

/** bun test treats an uncaught error as the test's failure before any process listener sees it. @internal */
export const setCallbackErrorReporterForTesting = (fake?: (error: unknown) => void): void => {
  reporter = fake ?? rethrowOnCleanStack;
};

/** `fn` with its throw sent to {@link reportCallbackError}: for a native callback that runs app listeners. */
export const reportingThrows =
  <A extends unknown[]>(fn: (...args: A) => void) =>
  (...args: A): void => {
    try {
      fn(...args);
    } catch (error) {
      reportCallbackError(error);
    }
  };

/** For a promise a fire-and-forget caller may ignore: Bun makes an unhandled rejection fatal. */
export const markHandled = <T>(promise: Promise<T>): Promise<T> => {
  promise.catch(() => undefined);
  return promise;
};
