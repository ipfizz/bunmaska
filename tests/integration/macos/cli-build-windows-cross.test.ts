import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildLinuxApp } from '../../../src/cli/build-linux';
import { buildWindowsApp } from '../../../src/cli/build-windows';
import { currentPlatform } from '../../../src/common/platform';

/** PE optional-header Subsystem: 2 = GUI (no console window), 3 = console. */
const peSubsystem = (exe: Uint8Array): number => {
  const view = new DataView(exe.buffer, exe.byteOffset, exe.byteLength);
  const peOffset = view.getUint32(0x3c, true);
  return view.getUint16(peOffset + 24 + 68, true);
};

// A cross-compile downloads Bun's Windows runtime, so only CI's e2e job runs it
// (BUNMASKA_TEST_CROSS_BUILD=1) and an offline validate never needs it.
const crossBuilds =
  currentPlatform() === 'macos' && process.env['BUNMASKA_TEST_CROSS_BUILD'] === '1';

describe('buildWindowsApp cross-compiled from macOS (integration)', () => {
  const workDir = mkdtempSync(join(tmpdir(), 'bunmaska-cli-build-windows-cross-'));
  /** Stands in for a WinCairo engine: the build checks only for WebKit2.dll. */
  const fakeEngine = (): string => {
    const dir = join(workDir, 'engine');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'WebKit2.dll'), '');
    return dir;
  };

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  test.skipIf(!crossBuilds)(
    'produces a GUI-subsystem .exe and its zip, replacing an earlier build',
    async () => {
      const entry = join(workDir, 'entry.ts');
      writeFileSync(entry, "console.log('hi');\n");
      const stale = join(workDir, 'out', 'windows-x64', 'Cross App', 'webkit', 'stale.dll');
      mkdirSync(join(stale, '..'), { recursive: true });
      writeFileSync(stale, '');
      writeFileSync(join(stale, '..', '..', 'engine.id'), 'system\n');

      const result = await buildWindowsApp({
        entry,
        name: 'Cross App',
        out: join(workDir, 'out'),
        embedEngine: fakeEngine(),
      });

      expect(peSubsystem(readFileSync(result.exePath))).toBe(2);
      expect(readFileSync(result.zip).subarray(0, 2).toString()).toBe('PK');
      expect(existsSync(stale)).toBe(false);
    },
    120000,
  );

  test.skipIf(!crossBuilds)(
    'a Windows build after a Linux one into the same --out ships no Linux file',
    async () => {
      const entry = join(workDir, 'shared.ts');
      writeFileSync(entry, "console.log('hi');\n");
      const out = join(workDir, 'shared-out');
      const linux = await buildLinuxApp({ entry, name: 'Shared', out, arch: 'x64' });
      const windows = await buildWindowsApp({
        entry,
        name: 'Shared',
        out,
        embedEngine: fakeEngine(),
      });
      expect(linux.appDir).not.toBe(windows.appDir);
      const zip = new TextDecoder().decode(readFileSync(windows.zip));
      expect(zip).not.toContain('Shared/usr/');
    },
    120000,
  );
});
