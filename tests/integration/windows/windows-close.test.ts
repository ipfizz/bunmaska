import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { resolveWindowsEngineDir } from '../../../src/main/platform/windows/webkit2-ffi';
import { probeOutput, runProbe } from '../../helpers/probe';

/**
 * Windows + engine only. Proves closing a `BrowserWindow` tears the live WinCairo
 * WebKit view down without crashing (the dispose path clears WebKit's clients
 * before hiding the window, so WebKit never re-enters a bun:ffi trampoline). Run
 * in a spawned subprocess; skipped when no engine resolves.
 */
const hasEngine = currentPlatform() === 'windows' && resolveWindowsEngineDir() !== undefined;

describe.skipIf(!hasEngine)('Windows window close', () => {
  test('closing a BrowserWindow with a live page does not crash', async () => {
    const fixture = `${import.meta.dir}/fixtures/window-close-probe.ts`;
    const probe = await runProbe([process.execPath, 'run', fixture], { timeoutMs: 25000 });
    expect(probe.stdout, probeOutput(probe)).toContain('CLOSE_OK destroyed=true,true');
    expect(probe.code, probeOutput(probe)).toBe(0);
  }, 30000);

  test('app quit with a live engine exits cleanly (no teardown crash)', async () => {
    const fixture = `${import.meta.dir}/fixtures/app-quit-probe.ts`;
    const probe = await runProbe([process.execPath, 'run', fixture], { timeoutMs: 25000 });
    expect(probe.stdout, probeOutput(probe)).toContain('QUITTING');
    expect(probe.code, probeOutput(probe)).toBe(0); // a WebKit teardown crash would be a non-zero code
  }, 30000);
});
