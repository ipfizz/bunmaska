import { describe, expect, test } from 'bun:test';
import { ExecResultChannel } from '../../../../src/main/platform/exec-result-channel';
import { settled } from '../../../helpers/settled';

/** A channel whose injected evaluator records the execId of each wrapper it runs. */
const channel = () => {
  const ids: number[] = [];
  const exec = new ExecResultChannel((source) => {
    const match = /execId: (\d+)/.exec(source);
    ids.push(Number(match?.[1]));
  });
  const deliver = (execId: number | undefined, outcome: string) =>
    exec.deliverExecResult(JSON.stringify({ execId, outcome }));
  return { exec, ids, deliver };
};

const isPending = async (promise: Promise<unknown>): Promise<boolean> => {
  const marker = Symbol('pending');
  return (await Promise.race([promise, Promise.resolve(marker)])) === marker;
};

describe('ExecResultChannel', () => {
  test('settles the pending call whose execId the page posts back', async () => {
    const { exec, ids, deliver } = channel();
    const result = exec.callAsync('return "{}";');
    deliver(ids[0], '{"v":2}');
    expect(await result).toBe('{"v":2}');
  });

  test('a guessed sequential execId cannot settle a pending call', async () => {
    const { exec, ids, deliver } = channel();
    const result = exec.callAsync('return "{}";');
    for (let guess = 0; guess < 100; guess += 1) {
      deliver(guess, '{"v":"forged"}');
    }
    expect(await isPending(result)).toBe(true);
    deliver(ids[0], '{"v":"real"}');
    expect(await result).toBe('{"v":"real"}');
  });

  test('malformed, unknown and primitive posts are dropped without throwing', () => {
    const { exec } = channel();
    for (const json of ['{not json', '{"outcome":"{}"}', 'null', '7']) {
      expect(() => exec.deliverExecResult(json)).not.toThrow();
    }
  });

  test('a new document rejects the calls its predecessor never answered', async () => {
    const { exec } = channel();
    const result = exec.callAsync('return new Promise(() => {});');
    exec.documentReplaced();
    expect(await settled(result)).toThrow('navigated away');
  });

  test('destroy rejects in-flight calls and later ones', async () => {
    const { exec } = channel();
    const inFlight = exec.callAsync('return "{}";');
    exec.destroy();
    expect(await settled(inFlight)).toThrow('destroyed');
    expect(await settled(exec.callAsync('return "{}";'))).toThrow('destroyed');
  });
});
