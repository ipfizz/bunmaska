import { describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { UpdateManifest } from '../../../../src/common/manifest';
import type { StagedUpdate } from '../../../../src/main/api/update-feed';
import {
  assertSwappable,
  deriveInstallRoot,
  installOnce,
  installStagedUpdate,
  type InstallerDeps,
  type SpawnOptions,
  spawnDetachedScript,
  stagedBundleDirName,
} from '../../../../src/main/api/update-installer';
import { shQuote, WINDOWS_INSTALL_SCRIPT } from '../../../../src/main/api/update-helper-scripts';

const manifest = (name: string): UpdateManifest => ({
  name,
  version: '2.0.0',
  channel: 'stable',
  os: 'macos',
  arch: 'arm64',
  hash: 'abc123',
  size: 8,
  artifact: 'my-app-stable-macos-arm64.tar.zst',
});

const staged = (name = 'My App'): StagedUpdate => ({
  manifest: manifest(name),
  tarPath: '/tmp/bunmaska-update-Xy12/update.tar',
});

describe('deriveInstallRoot', () => {
  test('macOS: the .app bundle root is three levels above the executable', () => {
    expect(deriveInstallRoot('/Applications/My App.app/Contents/MacOS/My App', 'macos')).toBe(
      '/Applications/My App.app',
    );
  });

  test('macOS: refuses an un-bundled executable (bun run layout)', () => {
    expect(deriveInstallRoot('/opt/homebrew/bin/bun', 'macos')).toBeUndefined();
  });

  test('macOS: refuses when the directory names are not Contents/MacOS', () => {
    expect(deriveInstallRoot('/tmp/Demo.app/Contents/Resources/Demo', 'macos')).toBeUndefined();
    expect(deriveInstallRoot('/tmp/Demo.app/Wrong/MacOS/Demo', 'macos')).toBeUndefined();
  });

  test('macOS: refuses when the bundle root does not end in .app', () => {
    expect(deriveInstallRoot('/tmp/NotABundle/Contents/MacOS/Demo', 'macos')).toBeUndefined();
  });

  test('Linux: the AppDir root sits above the usr/lib/<slug>/<slug> executable', () => {
    expect(deriveInstallRoot('/opt/demo/usr/lib/demo/demo', 'linux')).toBe('/opt/demo');
  });

  test('Linux: refuses a system binary whose AppDir would be the filesystem root', () => {
    expect(deriveInstallRoot('/usr/lib/demo/demo', 'linux')).toBeUndefined();
  });

  test('Linux: refuses any other layout', () => {
    expect(deriveInstallRoot('/opt/demo/usr/bin/demo', 'linux')).toBeUndefined();
    expect(deriveInstallRoot('/opt/demo/usr/lib/other/demo', 'linux')).toBeUndefined();
    expect(deriveInstallRoot('/opt/demo/lib/demo/demo', 'linux')).toBeUndefined();
  });

  test('Windows: the portable dir is the executable directory, never a root', () => {
    expect(deriveInstallRoot('/apps/Demo/Demo.exe', 'windows')).toBe('/apps/Demo');
    expect(deriveInstallRoot('/apps/Demo/demo.EXE', 'windows')).toBe('/apps/Demo');
    expect(deriveInstallRoot('/Demo.exe', 'windows')).toBeUndefined();
  });

  test('Windows: refuses a dev runner or any dir not laid out as <Name>/<Name>.exe', () => {
    expect(deriveInstallRoot('C:/Users/u/.bun/bin/bun.exe', 'windows')).toBeUndefined();
    expect(deriveInstallRoot('C:/tools/bun/bun.exe', 'windows')).toBeUndefined();
    expect(deriveInstallRoot('C:/tools/node/node.exe', 'windows')).toBeUndefined();
    expect(deriveInstallRoot('C:/Users/u/Downloads/Demo.exe', 'windows')).toBeUndefined();
  });
});

describe('stagedBundleDirName', () => {
  test('mirrors the bundle names bunmaska build tars up', () => {
    expect(stagedBundleDirName('My App', 'macos')).toBe('My App.app');
    expect(stagedBundleDirName('My App', 'linux')).toBe('My App');
    expect(stagedBundleDirName('My App', 'windows')).toBe('My App');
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

type Spawn = { argv: string[]; options: SpawnOptions | undefined };

type Harness = {
  deps: InstallerDeps;
  scripts: Array<{ path: string; text: string }>;
  spawns: string[][];
  spawnOptions: Array<SpawnOptions | undefined>;
  quits: number[];
};

const makeDeps = (execPath: string, os: 'macos' | 'linux' | 'windows'): Harness => {
  const scripts: Array<{ path: string; text: string }> = [];
  const calls: Spawn[] = [];
  const quits: number[] = [];
  const deps: InstallerDeps = {
    execPath: () => execPath,
    os: () => os,
    pid: () => 4242,
    writeScript: (path, text) => scripts.push({ path, text }),
    spawnDetached: (argv, options) => calls.push({ argv: [...argv], options }),
    quit: () => quits.push(1),
    assertSwappable: () => undefined,
  };
  return {
    deps,
    scripts,
    get spawns() {
      return calls.map((call) => call.argv);
    },
    get spawnOptions() {
      return calls.map((call) => call.options);
    },
    quits,
  };
};

describe('installStagedUpdate', () => {
  test('refuses an executable that is not an installed bundle by throwing, leaving the app running', () => {
    const h = makeDeps('/opt/homebrew/bin/bun', 'macos');
    expect(() => installStagedUpdate(staged(), h.deps)).toThrow(/not an installed macos bundle/);
    expect(h.scripts).toHaveLength(0);
    expect(h.spawns).toHaveLength(0);
    expect(h.quits).toHaveLength(0);
  });

  test('refuses, without quitting, when the install folder cannot take the swap', () => {
    const h = makeDeps('/Volumes/My App/My App.app/Contents/MacOS/My App', 'macos');
    const deps: InstallerDeps = {
      ...h.deps,
      assertSwappable: () => {
        throw new Error('read-only volume');
      },
    };
    expect(() => installStagedUpdate(staged(), deps)).toThrow('read-only volume');
    expect([h.scripts, h.spawns, h.quits]).toEqual([[], [], []]);
  });

  test('macOS: writes the sh helper, spawns it detached via /bin/sh, then quits', () => {
    const h = makeDeps('/Applications/My App.app/Contents/MacOS/My App', 'macos');
    installStagedUpdate(staged(), h.deps);
    expect(h.scripts).toHaveLength(1);
    const script = h.scripts[0];
    expect(script?.path).toBe(join('/tmp/bunmaska-update-Xy12', 'install.sh'));
    expect(script?.text).toContain("'open' '/Applications/My App.app' &");
    expect(script?.text).toContain("mv '/Applications/My App.app'");
    expect(h.spawns).toEqual([['/bin/sh', script?.path ?? '']]);
    expect(h.quits).toHaveLength(1);
  });

  test('Linux: the helper relaunches the AppDir binary', () => {
    const h = makeDeps('/opt/My App/usr/lib/my-app/my-app', 'linux');
    installStagedUpdate(staged(), h.deps);
    expect(h.scripts[0]?.text).toContain("'/opt/My App/usr/lib/my-app/my-app' &");
    expect(h.spawns[0]?.[0]).toBe('/bin/sh');
  });

  test('Windows: every path reaches the ASCII helper as an environment value, never script text', () => {
    const root = '/Users/José/Apps/Café 100% & (Co)';
    const h = makeDeps(`${root}/Café 100% & (Co).exe`, 'windows');
    const stage = '/Users/José/AppData/Local/Temp/bunmaska-update-ab';
    installStagedUpdate(
      { manifest: manifest('Café & Co'), tarPath: `${stage}/update.tar` },
      h.deps,
    );
    expect(h.scripts).toEqual([{ path: join(stage, 'install.cmd'), text: WINDOWS_INSTALL_SCRIPT }]);
    expect(WINDOWS_INSTALL_SCRIPT).toMatch(/^[\t\r\n -~]*$/);
    expect(h.spawns[0]?.slice(1)).toEqual(['/d', '/v:off', '/c', 'install.cmd']);
    expect(h.spawns[0]?.[0]).toMatch(/System32[\\/]cmd\.exe$/);
    expect(h.spawnOptions[0]).toEqual({
      cwd: stage,
      env: {
        BUNMASKA_UPDATE_PID: '4242',
        BUNMASKA_UPDATE_TAR: `${stage}/update.tar`,
        BUNMASKA_UPDATE_ROOT: root,
        BUNMASKA_UPDATE_STAGING: `${root}.update-staging-4242`,
        BUNMASKA_UPDATE_OLD: `${root}.update-old-4242`,
        BUNMASKA_UPDATE_BUNDLE: 'Café & Co',
        BUNMASKA_UPDATE_EXE: 'Café 100% & (Co).exe',
      },
    });
    expect(h.quits).toHaveLength(1);
  });
});

const pgidOf = (pid: number | string): string =>
  Bun.spawnSync(['ps', '-o', 'pgid=', '-p', String(pid)])
    .stdout.toString()
    .trim();

describe('spawnDetachedScript', () => {
  test.skipIf(process.platform === 'win32')(
    'starts the helper in its own session so it outlives the quitting app',
    async () => {
      const dir = mkdtempSync(join(tmpdir(), 'bunmaska-detach-'));
      try {
        const out = join(dir, 'pgid');
        spawnDetachedScript([
          '/bin/sh',
          '-c',
          `ps -o pgid= -p $$ > ${shQuote(`${out}.tmp`)}; mv ${shQuote(`${out}.tmp`)} ${shQuote(out)}`,
        ]);
        await waitForFile(out);
        expect(readFileSync(out, 'utf8').trim()).not.toBe(pgidOf(process.pid));
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );
});

describe('assertSwappable', () => {
  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'passes for a writable install folder and fails for a read-only one',
    () => {
      const parent = mkdtempSync(join(tmpdir(), 'bunmaska-swap-'));
      const root = join(parent, 'Demo.app');
      mkdirSync(root);
      try {
        assertSwappable(root, `${root}.update-probe-1`);
        expect(readdirSync(parent)).toEqual(['Demo.app']);
        chmodSync(parent, 0o555);
        expect(() => assertSwappable(root, `${root}.update-probe-1`)).toThrow(
          /cannot replace .*Demo\.app \(EACCES\)/,
        );
      } finally {
        chmodSync(parent, 0o755);
        rmSync(parent, { recursive: true, force: true });
      }
    },
  );
});

describe('installOnce', () => {
  test('spawns one helper per process: a later call, after a vetoed quit, only quits again', () => {
    const installs: string[] = [];
    const quits: number[] = [];
    const install = installOnce(
      (s) => installs.push(s.manifest.version),
      () => quits.push(1),
    );
    install(staged());
    install(staged());
    expect(installs).toEqual(['2.0.0']);
    expect(quits).toHaveLength(1);
  });

  test('retries the helper when the first attempt refused to swap', () => {
    let attempts = 0;
    const install = installOnce(
      () => {
        attempts += 1;
        if (attempts === 1) {
          throw new Error('read-only volume');
        }
      },
      () => undefined,
    );
    expect(() => install(staged())).toThrow('read-only volume');
    install(staged());
    expect(attempts).toBe(2);
  });
});
