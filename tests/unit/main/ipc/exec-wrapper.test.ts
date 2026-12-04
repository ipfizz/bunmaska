import { afterEach, describe, expect, test } from 'bun:test';
import {
  buildExecFunctionBody,
  buildExecWrapper,
  decodeExecOutcome,
  isScriptExpression,
  runExec,
} from '../../../../src/main/ipc/exec-wrapper';
import { settled } from '../../../helpers/settled';

/** The engine's native call: the body runs as an async function with `this` the page's window. */
const callAsync = async (body: string): Promise<string> => {
  const AsyncFunction = Object.getPrototypeOf(async () => undefined).constructor;
  return (await new AsyncFunction(body).call(globalThis)) as string;
};

const exec = (code: string): Promise<unknown> => runExec(code, callAsync);

// The page's global eval, swapped through its descriptor: a CSP refuses it before the code runs.
const pageEval = Object.getOwnPropertyDescriptor(globalThis, 'eval');
/** A page whose Content-Security-Policy has no 'unsafe-eval'. */
const refuseEval = (): void => {
  Object.defineProperty(globalThis, 'eval', {
    ...pageEval,
    value: () => {
      throw new EvalError('Refused to evaluate a string as JavaScript');
    },
  });
};

afterEach(() => {
  if (pageEval !== undefined) {
    Object.defineProperty(globalThis, 'eval', pageEval);
  }
});

describe('isScriptExpression', () => {
  test('is true for one expression, a trailing semicolon allowed', () => {
    for (const code of ['1 + 1', 'document.title;', '(async () => 1)()', 'new Promise(() => {})']) {
      expect(isScriptExpression(code)).toBe(true);
    }
  });

  test('is false for statements, and for blocks and declarations an expression would misread', () => {
    for (const code of [
      'const a = 1; a',
      'if (x) y()',
      '{ a: 1 }',
      'function f() {}',
      '/* lead */ class A {}',
      'async function g() {}',
      'return 1',
      '',
    ]) {
      expect(isScriptExpression(code)).toBe(false);
    }
  });

  test('is false for code that would close the wrapper and run outside it', () => {
    expect(isScriptExpression('1); globalThis.escaped = true; (2')).toBe(false);
  });
});

describe('runExec', () => {
  test('resolves an expression to its value, awaiting a Promise, with eval refused', async () => {
    refuseEval();
    expect(await exec('1 + 1')).toBe(2);
    expect(await exec('Promise.resolve({ a: [1, "x"] })')).toEqual({ a: [1, 'x'] });
    expect(await exec('undefined')).toBeUndefined();
  });

  test('resolves a statement list to its completion value through eval', async () => {
    expect(await exec('const n = 41; n + 1')).toBe(42);
    expect(await exec('var p = Promise.resolve("later"); p')).toBe('later');
  });

  test('rejects with the message of a throw or a rejection', async () => {
    expect(await settled(exec('(() => { throw new TypeError("bad thing"); })()'))).toThrow(
      'bad thing',
    );
    expect(await settled(exec('throw new Error("boom")'))).toThrow('boom');
    expect(await settled(exec('Promise.reject(Object.create(null))'))).toThrow();
  });

  test('rejects a result JSON cannot encode instead of hanging', async () => {
    expect(await settled(exec('10n'))).toThrow('not JSON-serializable');
  });

  test("runs a statement list natively when the page's CSP refuses eval", async () => {
    refuseEval();
    const programs: string[] = [];
    const evaluateProgram = async (program: string): Promise<unknown> => {
      programs.push(program);
      return 'ran natively';
    };
    expect(await runExec('const a = 1; a', callAsync, evaluateProgram)).toBe('ran natively');
    expect(programs).toEqual(['const a = 1; a']);
  });

  test('without a native program path a refused statement list rejects, naming the CSP', async () => {
    refuseEval();
    expect(await settled(exec('const a = 1; a'))).toThrow('unsafe-eval');
  });
});

describe('decodeExecOutcome', () => {
  test('reads a value, an error and a refusal', () => {
    expect(decodeExecOutcome('{"v":3}')).toEqual({ kind: 'value', value: 3 });
    expect(decodeExecOutcome('{}')).toEqual({ kind: 'value', value: undefined });
    expect(decodeExecOutcome('{"e":"boom"}')).toEqual({ kind: 'error', message: 'boom' });
    expect(decodeExecOutcome('{"refused":true}')).toEqual({ kind: 'refused' });
  });
});

describe('buildExecWrapper', () => {
  test("posts the body's outcome under the exec id to the page-world handler", async () => {
    const posted = await new Promise<string>((resolve) => {
      const fakeWindow = {
        webkit: { messageHandlers: { bunmaskaExec: { postMessage: resolve } } },
        JSON,
        Promise,
      };
      const wrapper = buildExecWrapper(7, 'bunmaskaExec', buildExecFunctionBody('6 * 7'));
      new Function('window', wrapper)(fakeWindow);
    });
    expect(JSON.parse(posted)).toEqual({ execId: 7, outcome: '{"v":42}' });
  });
});
