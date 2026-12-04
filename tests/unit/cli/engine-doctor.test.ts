import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BunmaskaConfig } from '../../../src/common/config-schema';
import type { EngineCommandDeps } from '../../../src/cli/engine-command';
import { runDoctor } from '../../../src/cli/engine-doctor';
import { currentArch, currentPlatform } from '../../../src/common/platform';

const HOST = `${currentPlatform()}-${currentArch()}`;
const ID = `webkitgtk-6.0-2.52.4-bunmaska1-${HOST}`;
const FOREIGN = `webkit-2-2.52.4-bunmaska1-${currentPlatform() === 'windows' ? 'linux' : 'windows'}-x64`;

const tmpDirs: string[] = [];
const makeTmpDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-doctor-'));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const capture = (root: string, config: BunmaskaConfig = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const deps: EngineCommandDeps = {
    root,
    out: (t) => out.push(t),
    err: (t) => err.push(t),
    readConfig: async () => config,
  };
  return { deps, out, err, text: () => out.join('\n') };
};

describe('doctor', () => {
  test('reports the runtime, store, and a clean system project (exit 0)', async () => {
    const c = capture(makeTmpDir(), {});
    expect(await runDoctor(undefined, c.deps)).toBe(0);
    expect(c.text()).toMatch(/Bunmaska doctor/);
    expect(c.text()).toMatch(/store:/);
  });

  test('exits 0 when the project pins an engine built for another machine', async () => {
    const c = capture(makeTmpDir(), { engine: { webkit: FOREIGN } });
    expect(await runDoctor('.', c.deps)).toBe(0);
    expect(c.text()).toMatch(/not used on this machine/);
  });

  test("names a pinned engine's family, so a Blink pin is not reported as WebKit", async () => {
    const blink = `cef-154.0.28-154.0.8037.58-bunmaska1-${HOST}`;
    const c = capture(makeTmpDir(), { engine: { webkit: blink } });
    await runDoctor('.', c.deps);
    expect(`${c.text()}\n${c.err.join('\n')}`).toContain(`pins ${blink} (Blink)`);
  });

  test('a missing Blink pin points at the Blink build tool, not the WebKit feed', async () => {
    const blink = `cef-154.0.28-154.0.8037.58-bunmaska1-${HOST}`;
    const c = capture(makeTmpDir(), { engine: { webkit: blink } });
    expect(await runDoctor('.', c.deps)).toBe(1);
    expect(c.err.join('\n')).toContain('build-cef-engine.ts');
  });

  test('a bare version pin says builds bake system (exit 0)', async () => {
    const c = capture(makeTmpDir(), { engine: { webkit: '2.52.4' } });
    expect(await runDoctor('.', c.deps)).toBe(0);
    expect(c.text()).toMatch(/builds bake `system`/);
  });

  test('names the web engine this OS runs', async () => {
    const c = capture(makeTmpDir());
    await runDoctor(undefined, c.deps);
    const engine = { macos: /WKWebView/, linux: /WebKitGTK/, windows: /WinCairo/ }[
      currentPlatform()
    ];
    expect(c.text()).toMatch(engine);
  });

  test('exits 1 with a message when the config cannot be read', async () => {
    const c = capture(makeTmpDir());
    const deps = {
      ...c.deps,
      readConfig: async () => {
        throw new Error('bunmaska.config is broken');
      },
    };
    expect(await runDoctor('.', deps)).toBe(1);
    expect(c.err.join('\n')).toMatch(/^bunmaska doctor: bunmaska.config is broken/);
  });

  test('exits 1 when the project pins an uninstalled engine', async () => {
    const c = capture(makeTmpDir(), { engine: { webkit: ID } });
    expect(await runDoctor('.', c.deps)).toBe(1);
    expect(c.err.join('\n')).toContain(ID);
  });
});
