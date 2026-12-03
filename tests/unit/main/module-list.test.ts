import { describe, expect, test } from 'bun:test';
import {
  IMPLEMENTED_MODULES,
  isImplemented,
  KNOWN_ELECTRON_MODULES,
  notImplementedMessage,
} from '../../../src/main/module-list';

describe('IMPLEMENTED_MODULES', () => {
  test('every implemented module is also a known Electron module', () => {
    const known: readonly string[] = KNOWN_ELECTRON_MODULES;
    for (const name of IMPLEMENTED_MODULES) {
      expect(known).toContain(name);
    }
  });
});

describe('isImplemented', () => {
  test('is true for a shipped module', () => {
    expect(isImplemented('app')).toBe(true);
  });

  test('is false for a known-but-unshipped module', () => {
    expect(isImplemented('crashReporter')).toBe(false);
  });

  test('is false for an unknown name', () => {
    expect(isImplemented('TotallyMadeUp')).toBe(false);
  });
});

describe('notImplementedMessage', () => {
  test('a module still to come is named as not implemented yet', () => {
    expect(notImplementedMessage('systemPreferences')).toStartWith(
      "Bunmaska: 'systemPreferences' is not implemented yet.",
    );
  });

  test('an out-of-scope module names its replacement', () => {
    expect(notImplementedMessage('net')).toStartWith(
      "Bunmaska: 'net' is out of scope by design; use fetch in the main process.",
    );
    expect(notImplementedMessage('utilityProcess')).toContain('use Bun.spawn or a Worker');
  });

  test('an out-of-scope module without a replacement says only that', () => {
    expect(notImplementedMessage('TouchBar')).toStartWith(
      "Bunmaska: 'TouchBar' is out of scope by design. See ",
    );
  });
});
