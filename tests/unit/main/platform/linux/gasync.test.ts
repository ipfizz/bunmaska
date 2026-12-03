import { CFunction, type Pointer } from 'bun:ffi';
import { describe, expect, test } from 'bun:test';
import {
  GASYNC_READY_CB_DEF,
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
