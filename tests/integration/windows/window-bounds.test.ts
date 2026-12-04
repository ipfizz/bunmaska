import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { resolveWindowsEngineDir } from '../../../src/main/platform/windows/webkit2-ffi';
import { probeOutput, runProbe } from '../../helpers/probe';

/**
 * Windows + engine only. `setBounds` / `setPosition` move + size the real native
 * window (Win32 `SetWindowPos`) and `getBounds` reads it back (`GetWindowRect`).
 * Spawned in a subprocess like the other engine probes.
 */
const hasEngine = currentPlatform() === 'windows' && resolveWindowsEngineDir() !== undefined;

describe.skipIf(!hasEngine)('Windows BrowserWindow setBounds/setPosition', () => {
  test('round-trip through SetWindowPos/GetWindowRect', async () => {
    const fixture = `${import.meta.dir}/fixtures/window-bounds-probe.ts`;
    const probe = await runProbe([process.execPath, 'run', fixture], { timeoutMs: 35000 });
    expect(probe.stdout, probeOutput(probe)).toContain('BOUNDS_OK');
    expect(probe.stdout, probeOutput(probe)).toContain('boundsOk=true');
    expect(probe.stdout, probeOutput(probe)).toContain('positionOk=true');
    expect(probe.code, probeOutput(probe)).toBe(0);
  }, 40000);
});
