import { afterEach, describe, expect, test } from 'bun:test';
import { BunmaskaError } from '../../../src/common/errors';
import { type LogRecord, resetLogger, setLogSink } from '../../../src/common/logger';
import {
  resetInertWarningsForTesting,
  unsupportedMember,
  warnInert,
} from '../../../src/main/member-shims';

afterEach(() => {
  resetLogger();
  resetInertWarningsForTesting();
});

describe('warnInert', () => {
  test('warns once per member, naming the member and why it does nothing', () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    warnInert('app.disableHardwareAcceleration');
    warnInert('app.disableHardwareAcceleration');
    warnInert('app.enableSandbox');
    expect(records.map((r) => [r.level, r.message])).toEqual([
      [
        'warn',
        'app.disableHardwareAcceleration() has no effect in Bunmaska: WebKit decides on GPU use itself',
      ],
      [
        'warn',
        "app.enableSandbox() has no effect in Bunmaska: pages never get Node, as under Electron's sandbox",
      ],
    ]);
  });
});

describe('unsupportedMember', () => {
  test('is a BunmaskaError coded ERR_NOT_SUPPORTED that names the member and the way out', () => {
    const error = unsupportedMember('session.webRequest');
    expect(error).toBeInstanceOf(BunmaskaError);
    expect(error.code).toBe('ERR_NOT_SUPPORTED');
    expect(error.message).toStartWith(
      "Bunmaska: 'session.webRequest' is not supported: WebKit has no request interception; set a Content-Security-Policy with a <meta> tag.",
    );
  });
});
