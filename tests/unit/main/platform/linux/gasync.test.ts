import { CFunction, type Pointer } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import {
  type Cancellables,
  GASYNC_READY_CB_DEF,
  runAsyncReadyWithin,
  runReadyBlocking,
} from '../../../../../src/main/platform/linux/gasync';

/** Calls the ready thunk the way GLib does once the operation completes. */
const fire = (callbackPtr: Pointer, result: number): void =>
  CFunction({ ptr: callbackPtr, ...GASYNC_READY_CB_DEF })(null, result as unknown as Pointer, null);

describe('runReadyBlocking (Electron *Sync dialogs on Linux)', () => {
  test('iterates the main context until the operation completes, then returns its answer', () => {
    let callbackPtr: Pointer | undefined;
    let iterations = 0;
    const answer = runReadyBlocking(
      (cbPtr) => {
        callbackPtr = cbPtr;
      },
      (result) => Number(result) * 2,
      () => {
        iterations += 1;
        if (iterations === 3 && callbackPtr !== undefined) {
          fire(callbackPtr, 21);
        }
      },
    );
    expect(answer).toBe(42);
    expect(iterations).toBe(3);
  });

  test("rethrows what the operation's finish threw", () => {
    expect(() =>
      runReadyBlocking(
        (cbPtr) => fire(cbPtr, 1),
        () => {
          throw new Error('GError: dismissed');
        },
        () => undefined,
      ),
    ).toThrow('GError: dismissed');
  });
});

describe('runAsyncReadyWithin (clipboard reads)', () => {
  const fakeCancellables = (): { cancellables: Cancellables; log: string[] } => {
    const log: string[] = [];
    return {
      log,
      cancellables: {
        create: () => 7 as unknown as Pointer,
        cancel: () => log.push('cancel'),
        release: () => log.push('release'),
      },
    };
  };

  test('answers the fallback and cancels the operation when GLib never calls back', async () => {
    const { cancellables, log } = fakeCancellables();
    const value = await runAsyncReadyWithin(
      10,
      'fallback',
      () => undefined,
      () => 'answer',
      cancellables,
    );
    expect(value).toBe('fallback');
    expect(log).toEqual(['cancel', 'release']);
  });

  test("answers GLib's result, with the cancellable passed to the operation", async () => {
    const { cancellables, log } = fakeCancellables();
    let given: Pointer | null = null;
    const value = await runAsyncReadyWithin(
      1000,
      'fallback',
      (callbackPtr, cancellable) => {
        given = cancellable;
        fire(callbackPtr, 5);
      },
      (result) => `answer ${Number(result)}`,
      cancellables,
    );
    expect(value).toBe('answer 5');
    expect(Number(given)).toBe(7);
    expect(log).toEqual(['release']);
  });
});
