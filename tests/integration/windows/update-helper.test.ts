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
import { join } from 'node:path';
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
      // Stands in for the app: the helper starts it from the swapped-in bundle.
      writeFileSync(
        join(src, bundle, 'relaunch.cmd'),
        '@echo relaunched>"%~dp0..\\relaunched.txt"\r\n@exit\r\n',
      );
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
      const helper = Bun.spawnSync(windowsHelperArgv(), {
        cwd: stage,
        env: {
          ...process.env,
          ...windowsHelperEnv({
            pid: exited.pid,
            tarPath: join(stage, 'update.tar'),
            installRoot: root,
            bundleDirName: bundle,
            exeName: 'relaunch.cmd',
          }),
        },
      });
      const output = `${helper.stdout.toString()}${helper.stderr.toString()}`;
      if (readFileSync(join(root, 'v'), 'utf8') !== 'new') {
        throw new Error(`the helper did not swap the bundle (exit ${helper.exitCode}):\n${output}`);
      }

      const marker = join(parent, 'relaunched.txt');
      try {
        await waitForFile(marker, 15_000);
      } catch (error) {
        // Tell "start never launched it" from "the stand-in cannot write under these characters".
        const direct = Bun.spawnSync(['cmd.exe', '/d', '/c', join(root, 'relaunch.cmd')]);
        throw new Error(
          `relaunch marker missing; running the stand-in directly ${existsSync(marker) ? 'wrote it' : 'did not write it either'} (exit ${direct.exitCode}: ${direct.stderr.toString()})\nhelper output:\n${output}`,
          { cause: error },
        );
      }
      expect(readFileSync(join(root, 'v'), 'utf8')).toBe('new');
      const { staging, old } = swapDirs(root, exited.pid);
      expect([existsSync(staging), existsSync(old)]).toEqual([false, false]);
      expect(existsSync(join(stage, 'update.tar'))).toBe(false);
    } finally {
      await removeTree(base);
    }
  }, 60_000);
});
