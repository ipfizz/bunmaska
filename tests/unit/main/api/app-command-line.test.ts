import { describe, expect, test } from 'bun:test';
import { CommandLine } from '../../../../src/main/api/app-command-line';

describe('app.commandLine', () => {
  test('reads back the launch switches, with or without a value, up to a bare --', () => {
    const line = new CommandLine(['/app', '--enable-logging', '-v=1', 'file.txt', '--', '--late']);
    expect(line.hasSwitch('enable-logging')).toBe(true);
    expect(line.getSwitchValue('enable-logging')).toBe('');
    expect(line.getSwitchValue('v')).toBe('1');
    expect(line.hasSwitch('late')).toBe(false);
    expect(line.hasSwitch('/app')).toBe(false);
  });

  test('an appended switch reads back until removeSwitch drops it', () => {
    const line = new CommandLine(['/app']);
    line.appendSwitch('disable-features', 'A,B');
    expect(line.getSwitchValue('disable-features')).toBe('A,B');
    line.removeSwitch('disable-features');
    expect(line.hasSwitch('disable-features')).toBe(false);
    expect(line.getSwitchValue('disable-features')).toBe('');
  });
});
