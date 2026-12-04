import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { currentPlatform } from '../../../src/common/platform';
import {
  swapDirs,
  WINDOWS_INSTALL_SCRIPT,
  windowsHelperArgv,
  windowsHelperEnv,
} from '../../../src/main/api/update-helper-scripts';

const isWindows = currentPlatform() === 'windows';

/** Removes `dir`, retrying while Windows still holds a handle in it; never throws (cleanup only). */
const removeTree = async (dir: string): Promise<void> => {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(dir, { recursive: true, force: true });
      return;
    } catch {
      await Bun.sleep(250);
    }
  }
};

/** Polls for a file the helper's relaunch writes; throws after `ms`. */
const waitForFile = async (path: string, ms: number): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!existsSync(path)) {
    if (Date.now() > deadline) {
      throw new Error(`${path} never appeared`);
    }
    await Bun.sleep(100);
  }
};

describe.skipIf(!isWindows)('the Windows update helper (real cmd and tar)', () => {
  test('swaps and relaunches through non-ASCII, %, &, (), [], ^ and ! in every path', async () => {
    const base = mkdtempSync(join(tmpdir(), 'bunmaska-helper-'));
    const parent = join(base, 'Café 100% & (Co) [x] ^! 日本');
    const bundle = 'Café';
    const root = join(parent, bundle);
    try {
      mkdirSync(root, { recursive: true });
      writeFileSync(join(root, 'v'), 'old');
      const src = join(base, 'src');
      mkdirSync(join(src, bundle), { recursive: true });
      writeFileSync(join(src, bundle, 'v'), 'new');
      // Stands in for the app, and is an exe as apps are: `start` hands a .cmd to `cmd /K`, which
      // drops the quotes around a path holding `&` or `(` and splits it, while an exe starts as is.
      const marker = join(base, 'relaunched.json');
      writeFileSync(
        join(base, 'stand-in.ts'),
        "require('node:fs').writeFileSync(process.env.BUNMASKA_TEST_MARKER, JSON.stringify({ cwd: process.cwd(), exe: process.execPath }));\n",
      );
      const compiled = Bun.spawnSync(
        [process.execPath, 'build', '--compile', 'stand-in.ts', '--outfile', 'relaunch.exe'],
        { cwd: base },
      );
      if (compiled.exitCode !== 0) {
        throw new Error(`could not compile the stand-in app: ${compiled.stderr.toString()}`);
      }
      renameSync(join(base, 'relaunch.exe'), join(src, bundle, 'relaunch.exe'));
      const tar = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
      expect(Bun.spawnSync([tar, '-cf', '..\\up.tar', '.'], { cwd: src }).exitCode).toBe(0);
      const stage = join(base, 'stage 100% & 日本');
      mkdirSync(stage);
      renameSync(join(base, 'up.tar'), join(stage, 'update.tar'));
      writeFileSync(join(stage, 'install.cmd'), WINDOWS_INSTALL_SCRIPT);
      const exited = Bun.spawn(['cmd.exe', '/d', '/c', 'exit 0']);
      await exited.exited;

      // Run in the foreground with its output kept: the app it waits for has already exited, so a
      // failure shows the exact cmd line that broke instead of a silent timeout.
      // The relaunched app inherits this environment, so it finds the marker path here.
      const env = { ...process.env, BUNMASKA_TEST_MARKER: marker };
      const helper = Bun.spawnSync(windowsHelperArgv(), {
        cwd: stage,
        env: {
          ...env,
          ...windowsHelperEnv({
            pid: exited.pid,
            tarPath: join(stage, 'update.tar'),
            installRoot: root,
            bundleDirName: bundle,
            exeName: 'relaunch.exe',
          }),
        },
      });
      const output = `${helper.stdout.toString()}${helper.stderr.toString()}`;
      if (readFileSync(join(root, 'v'), 'utf8') !== 'new') {
        throw new Error(`the helper did not swap the bundle (exit ${helper.exitCode}):\n${output}`);
      }

      try {
        await waitForFile(marker, 30_000);
      } catch (error) {
        // Tell "start never launched it" from "the stand-in cannot run from this folder".
        const direct = Bun.spawnSync([join(root, 'relaunch.exe')], { env });
        throw new Error(
          `the relaunched app never wrote its marker; started directly it ${existsSync(marker) ? 'did' : 'did not either'} (exit ${direct.exitCode}: ${direct.stderr.toString()})\nhelper output:\n${output}`,
          { cause: error },
        );
      }
      // The runner's temp dir reads 8.3-short on one side and long on the other: compare below it.
      const below = (path: string): string | undefined => {
        const at = path.toLowerCase().indexOf(basename(base).toLowerCase());
        return at === -1 ? undefined : path.slice(at).toLowerCase();
      };
      const launched = JSON.parse(readFileSync(marker, 'utf8')) as { cwd: string; exe: string };
      expect(below(launched.exe)).toBe(below(join(root, 'relaunch.exe')));
      expect(below(launched.cwd)).toBe(below(root));
      const { staging, old } = swapDirs(root, exited.pid);
      expect([existsSync(staging), existsSync(old)]).toEqual([false, false]);
      expect(existsSync(join(stage, 'update.tar'))).toBe(false);
    } finally {
      await removeTree(base);
    }
  }, 120_000);
});
