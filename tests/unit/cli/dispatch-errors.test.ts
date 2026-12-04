import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatch } from '../../../src/cli/index';
import type { BuildOptions, BuildTarget, Command } from '../../../src/cli/parse-args';
import { currentPlatform } from '../../../src/common/platform';
import { captureStdio } from '../../helpers/capture-stdio';

const originalCwd = process.cwd();
let dir: string | undefined;
afterEach(() => {
  process.chdir(originalCwd);
  if (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

const inProjectWithConfig = (config: string): void => {
  dir = mkdtempSync(join(tmpdir(), 'bunmaska-dispatch-errors-'));
  writeFileSync(join(dir, 'bunmaska.config.ts'), config);
  process.chdir(dir);
};

describe('dispatch error boundary', () => {
  test.each<Command>([
    { kind: 'build', entry: 'app.ts', options: {} },
    { kind: 'doctor' },
    { kind: 'run', entry: 'app.ts', args: [] },
  ])('$kind reports an invalid config as one stderr line and exits 1', async (command) => {
    inProjectWithConfig('export default { name: 42 };\n');
    let code = -1;
    const streams = await captureStdio(async () => {
      code = await dispatch(command, { runApp: async () => 0 });
    });
    expect(code).toBe(1);
    expect(streams.err.join('')).toMatch(/^[^\n]*"name" must be a string[^\n]*\n$/);
  });
});

describe('dispatch refuses build options that do not apply, before building', () => {
  const recordingBuilders = (built: string[]) => ({
    buildMac: async () => {
      built.push('macos');
      return '';
    },
    buildLinux: async () => {
      built.push('linux');
      return { appDir: '', tarball: '', deb: '' };
    },
    buildWindows: async () => {
      built.push('windows');
      return { appDir: '', exePath: '', zip: '' };
    },
  });

  const refuses = async (options: BuildOptions, message: string): Promise<void> => {
    inProjectWithConfig('export default { engine: { embed: true } };\n');
    const built: string[] = [];
    let code = -1;
    const streams = await captureStdio(async () => {
      code = await dispatch({ kind: 'build', entry: 'app.ts', options }, recordingBuilders(built));
    });
    expect(code).toBe(1);
    expect(built).toEqual([]);
    expect(streams.err.join('')).toContain(message);
  };

  test.each<[string, BuildOptions, string]>([
    ['--sign off macOS', { target: 'windows', sign: '-' }, '--sign is macOS-only'],
    ['--notarize off macOS', { target: 'windows', notarize: true }, '--notarize is macOS-only'],
    ['--dmg off macOS', { target: 'windows', dmg: true }, '--dmg is macOS-only'],
  ])('%s', async (_label, options, message) => {
    await refuses(options, message);
  });

  // A Windows host refuses --target linux first (BUILD_HOSTS).
  test.skipIf(currentPlatform() === 'windows').each<[string, BuildOptions, string]>([
    ['--embed-engine off Windows', { target: 'linux', embedEngine: 'x' }, 'Windows-only'],
    ['engine.embed on Linux', { target: 'linux' }, 'not supported on Linux'],
  ])('%s', async (_label, options, message) => {
    await refuses(options, message);
  });
});

describe('dispatch refuses a target before the renderer builds', () => {
  const refusesBeforeRenderer = async (target: BuildTarget, message: string): Promise<void> => {
    // A missing renderer entry would fail first if the renderer were built before the refusal.
    inProjectWithConfig(
      "export default { engine: { embed: true }, renderer: { entry: 'missing.tsx' } };\n",
    );
    let code = -1;
    const streams = await captureStdio(async () => {
      code = await dispatch({ kind: 'build', entry: 'app.ts', options: { target } });
    });
    expect(code).toBe(1);
    expect(streams.err.join('')).toContain(message);
  };

  // A Windows host refuses --target linux first (BUILD_HOSTS).
  test.skipIf(currentPlatform() === 'windows')('linux', async () => {
    await refusesBeforeRenderer('linux', 'not supported on Linux');
  });

  test('windows', async () => {
    await refusesBeforeRenderer('windows', 'engine.embed needs the pinned engine installed');
  });
});

describe('dispatch init', () => {
  test('scaffolds once, then refuses to overwrite the project', async () => {
    inProjectWithConfig('export default {};\n');
    const target = join(dir ?? '', 'demo-app');
    let codes: number[] = [];
    const streams = await captureStdio(async () => {
      codes = [
        await dispatch({ kind: 'init', dir: target }),
        await dispatch({ kind: 'init', dir: target }),
      ];
    });
    expect(codes).toEqual([0, 1]);
    expect(streams.out.join('')).toContain('Scaffolded demo-app');
    expect(streams.err.join('')).toContain('refusing to overwrite');
  });
});
