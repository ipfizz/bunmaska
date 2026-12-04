import { describe, expect, test } from 'bun:test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { buildShInstallScript, shQuote } from '../../../../src/main/api/update-helper-scripts';

describe('shQuote', () => {
  test('quotes spaces and embedded single quotes safely', () => {
    expect(shQuote('plain')).toBe("'plain'");
    expect(shQuote('with space')).toBe("'with space'");
    expect(shQuote("it's a trap")).toBe("'it'\\''s a trap'");
  });
});

/** Polls for a file a backgrounded helper writes; throws after 3s. */
const waitForFile = async (path: string): Promise<void> => {
  const deadline = Date.now() + 3000;
  while (!existsSync(path)) {
    if (Date.now() > deadline) {
      throw new Error(`${path} never appeared`);
    }
    await Bun.sleep(20);
  }
};

/** Runs the real sh helper against a temp install root holding `v` = "old". */
const runShHelper = async (
  tarContents: 'new-bundle' | 'missing-tar' | 'corrupt-tar',
): Promise<{ root: string; tarPath: string; relaunched: string; cleanup: () => void }> => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-helper-'));
  const root = join(dir, 'Demo');
  mkdirSync(root);
  writeFileSync(join(root, 'v'), 'old');
  const tarPath = join(dir, 'up.tar');
  if (tarContents === 'new-bundle') {
    mkdirSync(join(dir, 'src', 'Demo'), { recursive: true });
    writeFileSync(join(dir, 'src', 'Demo', 'v'), 'new');
    Bun.spawnSync(['tar', '-cf', tarPath, '-C', join(dir, 'src'), 'Demo']);
  } else if (tarContents === 'corrupt-tar') {
    writeFileSync(tarPath, 'not a tar');
  }
  const exited = Bun.spawn(['true']);
  await exited.exited;
  const relaunched = join(dir, 'relaunched');
  const scriptPath = join(dir, 'install.sh');
  writeFileSync(
    scriptPath,
    buildShInstallScript({
      pid: exited.pid,
      tarPath,
      installRoot: root,
      bundleDirName: 'Demo',
      relaunchArgv: ['touch', relaunched],
    }),
  );
  Bun.spawnSync(['/bin/sh', scriptPath]);
  return {
    root,
    tarPath,
    relaunched,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
};

describe('buildShInstallScript', () => {
  test.skipIf(process.platform === 'win32')(
    'swaps the extracted bundle into place and relaunches it',
    async () => {
      const run = await runShHelper('new-bundle');
      try {
        await waitForFile(run.relaunched);
        expect(readFileSync(join(run.root, 'v'), 'utf8')).toBe('new');
        expect(readdirSync(dirname(run.root)).filter((n) => n.includes('.update-'))).toEqual([]);
      } finally {
        run.cleanup();
      }
    },
  );

  test.skipIf(process.platform === 'win32')(
    'a failed extract leaves the installed app untouched and still relaunches it',
    async () => {
      const run = await runShHelper('missing-tar');
      try {
        await waitForFile(run.relaunched);
        expect(readFileSync(join(run.root, 'v'), 'utf8')).toBe('old');
        expect(readdirSync(dirname(run.root)).filter((n) => n.includes('.update-'))).toEqual([]);
      } finally {
        run.cleanup();
      }
    },
  );

  test.skipIf(process.platform === 'win32')(
    'a failed extract relaunches the old app and drops the staged tar',
    async () => {
      const run = await runShHelper('corrupt-tar');
      try {
        await waitForFile(run.relaunched);
        expect(readFileSync(join(run.root, 'v'), 'utf8')).toBe('old');
        expect(existsSync(run.tarPath)).toBe(false);
      } finally {
        run.cleanup();
      }
    },
  );

  test('Linux relaunch execs the AppDir binary instead of open', () => {
    const script = buildShInstallScript({
      pid: 7,
      tarPath: '/tmp/up.tar',
      installRoot: '/opt/demo',
      bundleDirName: 'demo',
      relaunchArgv: ['/opt/demo/usr/bin/demo'],
    });
    expect(script).toContain("'/opt/demo/usr/bin/demo' &");
    expect(script).not.toContain("'open'");
  });
});
