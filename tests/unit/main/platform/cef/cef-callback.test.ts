import { CFunction, FFIType, type Pointer } from 'bun:ffi';
import { afterEach, describe, expect, test } from 'bun:test';
import { type LogRecord, resetLogger, setLogSink } from '../../../../../src/common/logger';
import { uiCallback } from '../../../../../src/main/platform/cef/cef-callback';

afterEach(() => resetLogger());

/** Call the callback the way CEF does: through its C function pointer. */
const callFromC = (at: number, value: number): number =>
  Number(CFunction({ ptr: at as Pointer, args: [FFIType.i32], returns: FFIType.i32 })(value));

describe('uiCallback', () => {
  test('a throw is logged and answers CEF with the fallback, never 0 by accident', () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    const at = uiCallback(
      'on_before_popup',
      [FFIType.i32],
      FFIType.i32,
      () => {
        throw new Error('the popup window failed');
      },
      1,
    );
    expect(callFromC(at, 7)).toBe(1);
    expect(records.map((r) => r.message)).toEqual(['on_before_popup threw']);
  });

  test("passes the C arguments as numbers and returns the body's answer", () => {
    const at = uiCallback('echo', [FFIType.i32], FFIType.i32, (value) => value + 1);
    expect(callFromC(at, 41)).toBe(42);
  });
});
