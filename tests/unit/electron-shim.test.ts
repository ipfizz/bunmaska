import { describe, expect, test } from 'bun:test';
import electron, * as electronShim from '../../src/electron';
import { BunmaskaError } from '../../src/common/errors';
import { notImplementedMessage } from '../../src/main/module-list';

describe('bunmaska/electron', () => {
  test('a module Bunmaska lacks imports, then throws the actionable error on use', () => {
    const netLog = electronShim.netLog as { startLogging(path: string): void };
    expect(() => netLog.startLogging('/tmp/net.log')).toThrow(notImplementedMessage('netLog'));
    const BrowserView = electronShim.BrowserView as new () => unknown;
    expect(() => new BrowserView()).toThrow(notImplementedMessage('BrowserView'));
    let thrown: unknown;
    try {
      (electronShim.systemPreferences as { isDarkMode(): boolean }).isDarkMode();
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(BunmaskaError);
    expect((thrown as BunmaskaError).code).toBe('ERR_NOT_SUPPORTED');
  });

  test('the default export is the electron object, stubs included, unknown names absent', () => {
    expect(electron.app).toBe(electronShim.app);
    expect(electron.netLog).toBe(electronShim.netLog);
    expect((electron as Record<string, unknown>)['totallyMadeUp']).toBeUndefined();
  });
});
