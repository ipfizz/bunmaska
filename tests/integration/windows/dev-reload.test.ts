import { describe, expect, test } from 'bun:test';
import { currentPlatform } from '../../../src/common/platform';
import { resolveWindowsEngineDir } from '../../../src/main/platform/windows/webkit2-ffi';
import { probeOutput } from '../../helpers/probe';

/**
 * Windows + engine only. Proves `bunmaska dev`'s live-reload end-to-end: with
 * BUNMASKA_DEV naming its parent a `reload` command written on its stdin reloads the open
 * window's page in place (a second navigation), with no process restart — the
 * supervisor sends exactly this for a renderer-only change.
 *
 * Skipped unless BUNMASKA_WEBKIT_PATH points at a WinCairo engine directory.
 */
const hasEngine = currentPlatform() === 'windows' && resolveWindowsEngineDir() !== undefined;

describe.skipIf(!hasEngine)('Windows dev live-reload', () => {
  test('a reload command on stdin reloads the page in place', async () => {
    const fixture = `${import.meta.dir}/fixtures/dev-reload-probe.ts`;
    const proc = Bun.spawn([process.execPath, 'run', fixture], {
      env: { ...process.env, BUNMASKA_DEV: String(process.pid) },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 40000,
    });
    const stderr = new Response(proc.stderr).text();

    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let out = '';
    let sentReload = false;
    const deadline = Date.now() + 35000;
    while (Date.now() < deadline) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      out += decoder.decode(value);
      if (!sentReload && out.includes('DEV_RELOAD_READY')) {
        sentReload = true;
        proc.stdin.write('reload\n');
        proc.stdin.flush();
      }
      if (out.includes('DEV_RELOAD_OK') || out.includes('DEV_RELOAD_FAIL')) {
        break;
      }
    }
    const probe = { code: await proc.exited, stdout: out, stderr: await stderr };
    expect(out, probeOutput(probe)).toContain('DEV_RELOAD_READY');
    expect(out, probeOutput(probe)).toContain('DEV_RELOAD_OK');
  }, 45000);
});
