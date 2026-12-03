/**
 * For a native callback's catch: rethrow on a clean stack so `uncaughtException` handlers (the
 * app's, else Electron's default error box) see a listener's throw instead of it vanishing.
 */
export const reportCallbackError = (error: unknown): void => {
  queueMicrotask(() => {
    throw error;
  });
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
