import { describe, expect, test } from 'bun:test';
import { EventEmitter } from 'node:events';
import { resetLogger, setLogSink } from '../../../../../src/common/logger';
import { installTerminatingExit } from '../../../../../src/main/platform/windows/windows-exit';

/** TerminateProcess never returns; a throw stands in for that in a test process. */
class Terminated extends Error {}

const exitRun = () => {
  const target = new EventEmitter();
  const heard: string[] = [];
  const terminate = (code: number): never => {
    heard.push(`terminate ${code}`);
    throw new Terminated();
  };
  return { target, heard, terminate };
};

describe('installTerminatingExit', () => {
  test('runs the exit listeners registered after it, then terminates with the exit code', () => {
    const { target, heard, terminate } = exitRun();
    target.on('exit', () => heard.push('before'));
    installTerminatingExit(terminate, target);
    target.on('exit', (code: number) => heard.push(`after ${code}`));
    expect(() => target.emit('exit', 3)).toThrow(Terminated);
    expect(heard).toEqual(['before', 'after 3', 'terminate 3']);
  });

  test('a throwing later listener is logged and the ones after it still run', () => {
    setLogSink(() => undefined);
    try {
      const { target, heard, terminate } = exitRun();
      installTerminatingExit(terminate, target);
      target.on('exit', () => {
        throw new Error('save failed');
      });
      target.on('exit', () => heard.push('lock released'));
      expect(() => target.emit('exit', 0)).toThrow(Terminated);
      expect(heard).toEqual(['lock released', 'terminate 0']);
    } finally {
      resetLogger();
    }
  });
});
