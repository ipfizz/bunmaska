/**
 * Run `start` with settle callbacks under an `ms` deadline; a throw from `start` rejects. The
 * deadline only rejects: the native call is never cancelled and may still invoke its callback,
 * so that callback must stay alive (a closed trampoline would SIGSEGV).
 */
export const bounded = <T>(
  label: string,
  ms: number,
  start: (resolve: (value: T) => void, reject: (error: Error) => void) => void,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${ms}ms`));
    }, ms);
    const fail = (error: Error): void => {
      clearTimeout(timer);
      reject(error);
    };
    try {
      start((value) => {
        clearTimeout(timer);
        resolve(value);
      }, fail);
    } catch (cause) {
      fail(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });

/** Reject `promise` if it has not settled within `ms` (the operation itself keeps running). */
export const withDeadline = <T>(promise: Promise<T>, ms: number, label: string): Promise<T> =>
  bounded(label, ms, (resolve, reject) => {
    promise.then(resolve, reject);
  });
