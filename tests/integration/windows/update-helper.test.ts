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
import { spawnDetachedScript } from '../../../src/main/api/update-installer';

const isWindows = currentPlatform() === 'windows';

/** Polls for a file the detached helper's relaunch writes; throws after `ms`. */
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

      spawnDetachedScript(windowsHelperArgv(), {
        cwd: stage,
        env: windowsHelperEnv({
          pid: exited.pid,
          tarPath: join(stage, 'update.tar'),
          installRoot: root,
          bundleDirName: bundle,
          exeName: 'relaunch.cmd',
        }),
      });

      await waitForFile(join(parent, 'relaunched.txt'), 30_000);
      expect(readFileSync(join(root, 'v'), 'utf8')).toBe('new');
      const { staging, old } = swapDirs(root, exited.pid);
      expect([existsSync(staging), existsSync(old)]).toEqual([false, false]);
      expect(existsSync(join(stage, 'update.tar'))).toBe(false);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  }, 60_000);
});
