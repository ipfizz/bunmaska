import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { resolveWindowsEngineDir } from '../../../src/main/platform/windows/webkit2-ffi';
import { probeOutput, runProbe } from '../../helpers/probe';

/**
 * Windows + engine only. The full public-API proof: a real `BrowserWindow` loads
 * a page and a renderer `__bunmaska.invoke` round-trips through `ipcMain.handle`,
 * exercising the whole assembled backend (app -> WindowsApplication ->
 * WindowsWindow -> WindowsWebContents -> the bridge -> executeJavaScript).
 *
 * Driven in a spawned Bun subprocess (WebKit's multi-process model does not
 * coexist with the bun:test runner host). Skipped unless BUNMASKA_WEBKIT_PATH
 * points at a WinCairo engine directory.
 */
const hasEngine = currentPlatform() === 'windows' && resolveWindowsEngineDir() !== undefined;

describe.skipIf(!hasEngine)('Windows backend end-to-end', () => {
  test('a BrowserWindow round-trips ipcRenderer.invoke through ipcMain.handle', async () => {
    const fixture = `${import.meta.dir}/fixtures/ipc-e2e-probe.ts`;
    const probe = await runProbe([process.execPath, 'run', fixture], { timeoutMs: 35000 });
    expect(probe.stdout, probeOutput(probe)).toContain('E2E_OK "pong:x"');
  }, 40000);
});
