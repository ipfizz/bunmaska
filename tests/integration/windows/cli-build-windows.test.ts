import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildWindowsApp } from '../../../src/cli/build-windows';
import { currentPlatform } from '../../../src/common/platform';
import { bundledEngineDir } from '../../../src/main/platform/windows/webkit2-ffi';
import { settled } from '../../helpers/settled';
import { probeOutput, runProbe } from '../../helpers/probe';

// The entry never loads WebKit, so a stand-in engine dir exercises the embed path.
describe.skipIf(currentPlatform() !== 'windows')('buildWindowsApp (integration)', () => {
  let workDir: string;
  let outDir: string;
  const name = 'Test App';
  let result: { appDir: string; exePath: string; zip: string };

  beforeAll(async () => {
    workDir = mkdtempSync(join(tmpdir(), 'bunmaska-cli-build-windows-'));
    outDir = join(workDir, 'out');
    const entry = join(workDir, 'entry.ts');
    await Bun.write(entry, "process.stdout.write('BUILD_OK\\n');\nprocess.exit(0);\n");
    // A fake WinCairo engine dir (a stand-in WebKit2.dll + a dependency) so the
    // embed path is exercised without copying the real ~200 MB engine.
    const fakeEngine = join(workDir, 'fake-engine');
    mkdirSync(fakeEngine, { recursive: true });
    writeFileSync(join(fakeEngine, 'WebKit2.dll'), 'MZ-not-a-real-dll');
    writeFileSync(join(fakeEngine, 'icudt77.dll'), 'fake-icu');
    result = await buildWindowsApp({ entry, name, out: outDir, embedEngine: fakeEngine });
  }, 120000);

  afterAll(() => {
    rmSync(workDir, { recursive: true, force: true });
  });

  test('compiles a non-empty <Name>.exe into the portable dir', () => {
    const info = statSync(result.exePath);
    expect(info.isFile()).toBe(true);
    expect(info.size).toBeGreaterThan(0);
    expect(result.exePath.endsWith(join('Test App', 'Test App.exe'))).toBe(true);
  });

  test('the compiled binary is a Windows PE (MZ magic)', () => {
    const buf = readFileSync(result.exePath);
    expect(buf[0]).toBe(0x4d); // 'M'
    expect(buf[1]).toBe(0x5a); // 'Z'
  });

  test('bakes engine.id (system by default) beside the executable', () => {
    const baked = readFileSync(join(result.appDir, 'engine.id'), 'utf8').trim();
    expect(baked).toBe('system');
  });

  test('the produced .exe runs and prints its marker', async () => {
    const probe = await runProbe([result.exePath], { timeoutMs: 25000 });
    expect(probe.code, probeOutput(probe)).toBe(0);
    expect(probe.stdout, probeOutput(probe)).toContain('BUILD_OK');
  }, 30000);

  test('produces a non-empty .zip (PKZIP magic) named <Name>-windows-x64.zip', () => {
    const info = statSync(result.zip);
    expect(info.isFile()).toBe(true);
    expect(info.size).toBeGreaterThan(0);
    expect(result.zip.endsWith('Test App-windows-x64.zip')).toBe(true);
    const buf = readFileSync(result.zip);
    expect(buf[0]).toBe(0x50); // 'P'
    expect(buf[1]).toBe(0x4b); // 'K'
  });

  test('--embed-engine copies the whole engine closure into webkit/', () => {
    expect(existsSync(join(result.appDir, 'webkit', 'WebKit2.dll'))).toBe(true);
    expect(existsSync(join(result.appDir, 'webkit', 'icudt77.dll'))).toBe(true);
  });

  test('the runtime resolves the bundled engine next to the exe (no env vars)', () => {
    // What a launched <Name>.exe would see: a webkit/ sibling with WebKit2.dll.
    expect(bundledEngineDir(result.exePath, existsSync)).toBe(join(result.appDir, 'webkit'));
  });
});

describe.skipIf(currentPlatform() !== 'windows')('buildWindowsApp embed validation', () => {
  test('--embed-engine rejects a directory with no WebKit2.dll', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bunmaska-bad-engine-'));
    try {
      const entry = join(dir, 'app.ts');
      await Bun.write(entry, 'process.exit(0);\n');
      expect(
        await settled(
          buildWindowsApp({ entry, name: 'X', out: join(dir, 'out'), embedEngine: dir }),
        ),
      ).toThrow(/no WebKit2\.dll/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
