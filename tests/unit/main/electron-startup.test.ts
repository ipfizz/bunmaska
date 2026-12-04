import { afterEach, describe, expect, test } from 'bun:test';
import { BunmaskaError } from '../../../src/common/errors';
import { type LogRecord, resetLogger, setLogSink } from '../../../src/common/logger';
import { app } from '../../../src/main/api/app';
import { BrowserWindow } from '../../../src/main/api/browser-window';
import { WebContents } from '../../../src/main/api/web-contents';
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

  test("a window's startup calls are accepted too, each warning once", () => {
    const records: LogRecord[] = [];
    setLogSink((record) => records.push(record));
    const win = { setIcon: BrowserWindow.prototype.setIcon };
    win.setIcon('/app/icon.png');
    const contents = { setVisualZoomLevelLimits: WebContents.prototype.setVisualZoomLevelLimits };
    void contents.setVisualZoomLevelLimits(1, 1);
    void contents.setVisualZoomLevelLimits(1, 3);
    expect(records.map((record) => record.message.slice(0, record.message.indexOf('()')))).toEqual([
      'BrowserWindow.setIcon',
      'webContents.setVisualZoomLevelLimits',
    ]);
  });

  test('URL scheme registration answers false instead of crashing startup', () => {
    expect(app.setAsDefaultProtocolClient('demo')).toBe(false);
    expect(app.isDefaultProtocolClient('demo')).toBe(false);
  });

  test('launch at login reads as not registered, and setting it is accepted', () => {
    app.setLoginItemSettings({ openAtLogin: true });
    expect(app.getLoginItemSettings()).toEqual(
      expect.objectContaining({ openAtLogin: false, status: 'not-registered', launchItems: [] }),
    );
  });

  test('a security or routing hook throws instead of silently doing nothing', () => {
    expect(refusal(() => session.defaultSession.webRequest)).toBe('session.webRequest');
    expect(refusal(() => session.fromPartition('persist:main'))).toBe('session.fromPartition');
  });

  test("fromPartition('') is the default session, as in Electron", () => {
    expect(session.fromPartition('')).toBe(session.defaultSession);
  });
});
