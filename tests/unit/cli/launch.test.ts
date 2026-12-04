import { describe, expect, test } from 'bun:test';
import { windowsEngineProblem } from '../../../src/cli/launch';

const WINDOWS = { os: 'windows', arch: 'x64' } as const;
const PIN = 'webkit-2-2.52.4-bunmaska1-windows-x64';

describe('windowsEngineProblem', () => {
  test('an app with no engine is told the commands that get one', () => {
    const problem = windowsEngineProblem(undefined, WINDOWS, () => false, {});
    expect(problem).toContain('bunmaska engine available');
    expect(problem).toContain('bunmaska engine install <id>');
    expect(problem).not.toContain('BUNMASKA_');
  });

  test('a pinned engine that is not installed names its exact install command', () => {
    expect(windowsEngineProblem(PIN, WINDOWS, () => false, {})).toContain(
      `run bunmaska engine install ${PIN}`,
    );
    expect(windowsEngineProblem(PIN, WINDOWS, () => true, {})).toBeUndefined();
  });

  test('other systems have a WebKit to fall back on', () => {
    expect(windowsEngineProblem(undefined, { os: 'macos', arch: 'arm64' }, () => false, {})).toBe(
      undefined,
    );
  });
});
