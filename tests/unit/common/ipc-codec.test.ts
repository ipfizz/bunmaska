import { describe, expect, test } from 'bun:test';
import { decodeIpcValue, encodeIpcValue } from '../../../src/common/ipc-codec';

const roundTrip = (value: unknown): unknown => decodeIpcValue(encodeIpcValue(value));

describe('the IPC codec carries structured-clone types', () => {
  test('keeps undefined in argument slots and object properties', () => {
    expect(roundTrip([undefined, 1, undefined])).toEqual([undefined, 1, undefined]);
    const object = roundTrip({ a: undefined, b: 2 }) as Record<string, unknown>;
    expect(Object.keys(object)).toEqual(['a', 'b']);
    expect(object['a']).toBeUndefined();
  });

  test('keeps the numbers JSON turns into null', () => {
    const [nan, inf, negInf, negZero] = roundTrip([
      Number.NaN,
      Infinity,
      -Infinity,
      -0,
    ]) as number[];
    expect(nan).toBeNaN();
    expect(inf).toBe(Infinity);
    expect(negInf).toBe(-Infinity);
    expect(Object.is(negZero, -0)).toBe(true);
  });

  test('revives dates, regular expressions, maps, sets and bigints', () => {
    const date = new Date('2026-12-03T10:00:00Z');
    const [d, r, m, s, b] = roundTrip([
      date,
      /a+b/gi,
      new Map<unknown, unknown>([['k', new Set([1])]]),
      new Set(['x']),
      2n ** 70n,
    ]) as [Date, RegExp, Map<unknown, unknown>, Set<unknown>, bigint];
    expect(d).toBeInstanceOf(Date);
    expect(d.getTime()).toBe(date.getTime());
    expect(r.source).toBe('a+b');
    expect(r.flags).toBe('gi');
    expect(m.get('k')).toEqual(new Set([1]));
    expect(s).toEqual(new Set(['x']));
    expect(b).toBe(2n ** 70n);
  });

  test('carries binary as the same typed array type, and a Buffer as a Uint8Array', () => {
    const [bytes, floats, buffer, raw] = roundTrip([
      Buffer.from('hi'),
      new Float64Array([1.5, -2]),
      new Uint8Array([9, 8, 7]).subarray(1),
      new Uint8Array([1, 2]).buffer,
    ]) as [Uint8Array, Float64Array, Uint8Array, ArrayBuffer];
    expect(bytes).toEqual(new Uint8Array([104, 105]));
    expect(Buffer.isBuffer(bytes)).toBe(false);
    expect(floats).toEqual(new Float64Array([1.5, -2]));
    expect(buffer).toEqual(new Uint8Array([8, 7]));
    expect(raw).toBeInstanceOf(ArrayBuffer);
    expect([...new Uint8Array(raw)]).toEqual([1, 2]);
  });

  test('carries an error with its name, message and stack', () => {
    class NotFoundError extends Error {
      override name = 'NotFoundError';
    }
    const sent = new NotFoundError('missing');
    const [custom, typeError] = roundTrip([sent, new TypeError('bad')]) as [Error, Error];
    expect(custom).toBeInstanceOf(Error);
    expect(custom.name).toBe('NotFoundError');
    expect(custom.message).toBe('missing');
    expect(custom.stack).toBe(sent.stack);
    expect(typeError).toBeInstanceOf(TypeError);
  });

  test('copies class instances as plain data and keeps a user $bm key intact', () => {
    class Point {
      constructor(
        readonly x: number,
        readonly y: number,
      ) {}
    }
    expect(roundTrip(new Point(1, 2))).toEqual({ x: 1, y: 2 });
    expect(roundTrip({ $bm: 'u', v: 1 })).toEqual({ $bm: 'u', v: 1 });
  });

  test('never lets a __proto__ key reach the prototype', () => {
    const decoded = decodeIpcValue('{"__proto__":{"polluted":true}}') as Record<string, unknown>;
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype);
    expect(({} as Record<string, unknown>)['polluted']).toBeUndefined();
  });
});

describe('the IPC codec refuses what structured clone refuses', () => {
  test.each([
    ['a function', () => 1],
    ['a symbol', Symbol('s')],
    ['a promise', Promise.resolve(1)],
    ['a WeakMap', new WeakMap()],
  ])('throws on %s', (_label, value) => {
    expect(() => encodeIpcValue({ value })).toThrow(/could not be cloned/);
  });

  test('throws on a cycle instead of overflowing the stack', () => {
    const cyclic: Record<string, unknown> = {};
    cyclic['self'] = cyclic;
    expect(() => encodeIpcValue(cyclic)).toThrow(/circular/);
  });

  test('sends a shared, acyclic reference twice', () => {
    const shared = { n: 1 };
    expect(roundTrip([shared, shared])).toEqual([{ n: 1 }, { n: 1 }]);
  });

  test('never revives the function and promise references only contextBridge adopts', () => {
    expect(() => decodeIpcValue('{"$bm":"F","v":1}')).toThrow(TypeError);
    expect(() => decodeIpcValue('{"$bm":"P","v":1}')).toThrow(TypeError);
  });

  test('rejects a typed-array tag naming something that is not a typed array', () => {
    expect(() => decodeIpcValue('{"$bm":"T","v":["Function","AA=="]}')).toThrow(TypeError);
  });
});
