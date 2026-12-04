import { JSCallback, type Pointer } from 'bun:ffi';
import { FFIError } from '../../../common/errors';
import { loadGioFFI } from './gio-ffi';
import { loadGlibFFI } from './glib-ffi';
import { loadGObjectFFI } from './gobject-ffi';

/** ABI shape for `GAsyncReadyCallback`: `(source, result, user_data) -> void`. */
export const GASYNC_READY_CB_DEF = { args: ['ptr', 'ptr', 'ptr'], returns: 'void' } as const;

/** Retained so Bun cannot GC a thunk GLib still holds. */
const inFlight = new Set<JSCallback>();

/**
 * A one-shot ready thunk calling `onReady`. It closes on a later tick, never inside its own
 * invocation (D022b); if the operation never completes it stays retained, because native
 * code may still invoke it.
 */
const oneShotReady = (onReady: (result: Pointer) => void): Pointer => {
  const callback = new JSCallback((_source: Pointer, result: Pointer, _userData: Pointer) => {
    onReady(result);
    setTimeout(() => {
      inFlight.delete(callback);
      callback.close();
    }, 0);
  }, GASYNC_READY_CB_DEF);
  inFlight.add(callback);
  const cbPtr = callback.ptr;
  if (cbPtr === null) {
    inFlight.delete(callback);
    throw new FFIError('Failed to allocate a GAsyncReadyCallback thunk');
  }
  return cbPtr;
};

/** Start one async GLib operation; `settle` runs in its callback (call the `*_finish` there), a throw rejects. */
export const runAsyncReady = <T>(
  start: (callbackPtr: Pointer) => void,
  settle: (result: Pointer) => T,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    start(
      oneShotReady((result) => {
        try {
          resolve(settle(result));
        } catch (cause) {
          reject(cause instanceof Error ? cause : new Error(String(cause)));
        }
      }),
    );
  });

/** The GCancellable calls {@link runAsyncReadyWithin} makes; injectable for tests. */
export type Cancellables = {
  create(): Pointer | null;
  cancel(cancellable: Pointer): void;
  release(cancellable: Pointer): void;
};

const gioCancellables: Cancellables = {
  create: () => loadGioFFI().symbols.g_cancellable_new(),
  cancel: (cancellable) => loadGioFFI().symbols.g_cancellable_cancel(cancellable),
  release: (cancellable) => loadGObjectFFI().symbols.g_object_unref(cancellable),
};

/**
 * {@link runAsyncReady} that answers `fallback` once GLib has not called back within `ms`, and
 * cancels the operation. The thunk stays retained until GLib does call it: an X11 clipboard
 * read ignores the cancel and answers only when the selection owner does.
 */
export const runAsyncReadyWithin = <T>(
  ms: number,
  fallback: T,
  start: (callbackPtr: Pointer, cancellable: Pointer | null) => void,
  settle: (result: Pointer) => T | Promise<T>,
  cancellables: Cancellables = gioCancellables,
): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    let cancellable = cancellables.create();
    const release = (): void => {
      if (cancellable !== null) {
        cancellables.release(cancellable);
        cancellable = null;
      }
    };
    const timer = setTimeout(() => {
      if (cancellable !== null) {
        cancellables.cancel(cancellable);
      }
      release();
      resolve(fallback);
    }, ms);
    const onReady = (result: Pointer): void => {
      clearTimeout(timer);
      release();
      try {
        resolve(settle(result));
      } catch (cause) {
        reject(cause instanceof Error ? cause : new Error(String(cause)));
      }
    };
    try {
      start(oneShotReady(onReady), cancellable);
    } catch (cause) {
      clearTimeout(timer);
      release();
      reject(cause instanceof Error ? cause : new Error(String(cause)));
    }
  });

const MAY_BLOCK_TRUE = 1;

const iterateDefaultContext = (): void => {
  loadGlibFFI().symbols.g_main_context_iteration(null, MAY_BLOCK_TRUE);
};

/**
 * The blocking twin, for Electron's `*Sync` dialogs: a nested main-context loop until the
 * operation completes, as `gtk_dialog_run` was. No microtask runs inside it, so it suits only
 * an operation GTK completes on its own, never one that awaits a Promise (D033).
 */
export const runReadyBlocking = <T>(
  start: (callbackPtr: Pointer) => void,
  settle: (result: Pointer) => T,
  iterate: () => void = iterateDefaultContext,
): T => {
  let outcome: { readonly value: T } | { readonly error: unknown } | undefined;
  start(
    oneShotReady((result) => {
      try {
        outcome = { value: settle(result) };
      } catch (error) {
        outcome = { error };
      }
    }),
  );
  while (outcome === undefined) {
    iterate();
  }
  if ('error' in outcome) {
    throw outcome.error;
  }
  return outcome.value;
};
