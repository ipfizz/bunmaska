import { describe, expect, test } from 'bun:test';
import { runInThisContext } from 'node:vm';
import {
  programOutcome,
  wrapProgram,
} from '../../../../../src/main/platform/windows/windows-evaluate';

const SENTINEL = 'bunmaska-exec-error-test';
/** Runs a wrapped program as the engine would: a classic script whose completion value returns. */
const evaluate = (program: string): unknown => runInThisContext(wrapProgram(program, SENTINEL));

describe('wrapProgram', () => {
  test("keeps a statement list's completion value", () => {
    expect(evaluate('const a = 20; a + 22;')).toBe(42);
    expect(evaluate('if (true) { "yes" } else { "no" }')).toBe('yes');
  });

  test('turns a throw into the sentinel pair, with its message', () => {
    expect(evaluate('null.x;')).toEqual([SENTINEL, expect.stringContaining('null')]);
    expect(evaluate('throw "plain";')).toEqual([SENTINEL, 'plain']);
  });

  test('a trailing line comment cannot swallow the closing brace', () => {
    expect(evaluate('7 // seven')).toBe(7);
  });
});

describe('programOutcome', () => {
  test('a sentinel pair rejects with the thrown message; any other value is the result', () => {
    expect(() => programOutcome([SENTINEL, 'boom'], SENTINEL)).toThrow('boom');
    expect(programOutcome([SENTINEL.slice(1), 'boom'], SENTINEL)).toEqual([
      SENTINEL.slice(1),
      'boom',
    ]);
    expect(programOutcome(42, SENTINEL)).toBe(42);
    expect(programOutcome(undefined, SENTINEL)).toBeUndefined();
  });
});
