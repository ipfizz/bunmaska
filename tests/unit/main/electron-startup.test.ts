import { afterEach, describe, expect, test } from 'bun:test';
import { BunmaskaError } from '../../../src/common/errors';
import { type LogRecord, resetLogger, setLogSink } from '../../../src/common/logger';
import { app } from '../../../src/main/api/app';
import { crashReporter } from '../../../src/main/api/crash-reporter';
import { session } from '../../../src/main/api/session';
import { resetInertWarningsForTesting } from '../../../src/main/member-shims';

afterEach(() => {
  resetLogger();
  resetInertWarningsForTesting();
});

/** The member a not-supported error names, or the message when it is some other throw. */
const refusal = (run: () => unknown): string => {
  try {
    run();
  } catch (error) {
    if (error instanceof BunmaskaError && error.code === 'ERR_NOT_SUPPORTED') {
      return /'([^']+)'/.exec(error.message)?.[1] ?? error.message;
    }
    return String(error);
  }
  return 'no throw';
};

describe('Electron startup code', () => {
  test('runs through the inert members, which warn once each', () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
    app.commandLine.appendSwitch('ignore-gpu-blocklist');
    app.disableHardwareAcceleration();
    app.enableSandbox();
    app.setAboutPanelOptions({ applicationName: 'Demo' });
    crashReporter.start({ uploadToServer: false });
    expect(records.map((record) => record.message.slice(0, record.message.indexOf('()')))).toEqual([
      'app.commandLine.appendSwitch',
      'app.disableHardwareAcceleration',
      'app.enableSandbox',
      'app.setAboutPanelOptions',
      'crashReporter.start',
    ]);
  });

  test('a security or routing hook throws instead of silently doing nothing', () => {
    expect(refusal(() => app.setAsDefaultProtocolClient('demo'))).toBe(
      'app.setAsDefaultProtocolClient',
    );
    expect(refusal(() => session.defaultSession.webRequest)).toBe('session.webRequest');
    expect(refusal(() => session.fromPartition('persist:main'))).toBe('session.fromPartition');
  });

  test("fromPartition('') is the default session, as in Electron", () => {
    expect(session.fromPartition('')).toBe(session.defaultSession);
  });
});
