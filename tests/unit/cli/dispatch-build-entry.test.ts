import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { BuildLinuxAppOptions } from '../../../src/cli/build-linux';
import type { BuildWindowsAppOptions } from '../../../src/cli/build-windows';
import { dispatch } from '../../../src/cli/index';
import { currentPlatform } from '../../../src/common/platform';
import { captureStdio } from '../../helpers/capture-stdio';

describe('dispatch resolves the build entry from bunmaska.config.ts', () => {
  const originalCwd = process.cwd();
  let dir: string | undefined;

  afterEach(() => {
    process.chdir(originalCwd);
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  const buildWithConfig = async (
    entry: string | undefined,
  ): Promise<{ code: number; captured: BuildWindowsAppOptions | undefined }> => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-build-entry-'));
    writeFileSync(
      join(dir, 'bunmaska.config.ts'),
      "export default { name: 'Demo', entry: 'src/main.ts' };\n",
    );
    process.chdir(dir);
    let captured: BuildWindowsAppOptions | undefined;
    const code = await dispatch(
      { kind: 'build', ...(entry === undefined ? {} : { entry }), options: { target: 'windows' } },
      {
        buildWindows: async (opts) => {
          captured = opts;
          return { appDir: '', exePath: '', zip: '' };
        },
      },
    );
    return { code, captured };
  };

  test('no entry and no config entry is a loud failure', async () => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-build-entry-'));
    process.chdir(dir);
    const code = await dispatch({ kind: 'build', options: {} });
    expect(code).toBe(1);
  });

  test("the config's entry and name are used when the argument is omitted", async () => {
    const { code, captured } = await buildWithConfig(undefined);
    expect(code).toBe(0);
    expect(captured?.entry).toBe('src/main.ts');
    expect(captured?.name).toBe('Demo');
  });

  test('an explicit entry still wins over the config', async () => {
    const { code, captured } = await buildWithConfig('other.ts');
    expect(code).toBe(0);
    expect(captured?.entry).toBe('other.ts');
  });
});

describe("dispatch names the app after package.json, as Electron's packagers do", () => {
  const originalCwd = process.cwd();
  const dirs: string[] = [];
  afterEach(() => {
    process.chdir(originalCwd);
    for (const made of dirs.splice(0)) {
      rmSync(made, { recursive: true, force: true });
    }
  });

  const nameFor = async (pkg: object): Promise<string | undefined> => {
    const made = mkdtempSync(join(tmpdir(), 'bunmaska-build-name-'));
    dirs.push(made);
    writeFileSync(join(made, 'package.json'), JSON.stringify(pkg));
    process.chdir(made);
    let captured: BuildWindowsAppOptions | undefined;
    await dispatch(
      { kind: 'build', entry: 'main.js', options: { target: 'windows' } },
      {
        buildWindows: async (opts) => {
          captured = opts;
          return { appDir: '', exePath: '', zip: '' };
        },
      },
    );
    return captured?.name;
  };

  test('productName, then name without its npm scope, then the entry file', async () => {
    expect(await nameFor({ name: 'notes', productName: 'Notes Pro' })).toBe('Notes Pro');
    expect(await nameFor({ name: '@acme/notes' })).toBe('notes');
    expect(await nameFor({})).toBe('main');
  });
});

// A Windows host refuses --target linux (BUILD_HOSTS): its builder's inputs are tested elsewhere.
const linuxBuilds = currentPlatform() !== 'windows';

describe.skipIf(!linuxBuilds)('dispatch takes the .deb maintainer from package.json', () => {
  const originalCwd = process.cwd();
  let dir: string | undefined;
  afterEach(() => {
    process.chdir(originalCwd);
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  test('passes the author through to the Linux builder', async () => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-build-maintainer-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ author: 'Ada <ada@example.com>' }));
    process.chdir(dir);
    let captured: BuildLinuxAppOptions | undefined;
    await dispatch(
      { kind: 'build', entry: 'app.ts', options: { target: 'linux', name: 'Demo' } },
      {
        buildLinux: async (opts) => {
          captured = opts;
          return { appDir: '', tarball: '', deb: '' };
        },
      },
    );
    expect(captured?.maintainer).toBe('Ada <ada@example.com>');
  });
});

describe.skipIf(!linuxBuilds)(
  "dispatch describes the app with its own package.json, never as Bunmaska's",
  () => {
    const originalCwd = process.cwd();
    let dir: string | undefined;
    afterEach(() => {
      process.chdir(originalCwd);
      if (dir !== undefined) {
        rmSync(dir, { recursive: true, force: true });
        dir = undefined;
      }
    });

    const captured = async (pkg: object): Promise<Record<string, unknown>> => {
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-build-description-'));
      writeFileSync(join(dir, 'package.json'), JSON.stringify(pkg));
      process.chdir(dir);
      const seen: Record<string, unknown> = {};
      for (const target of ['linux', 'windows'] as const) {
        await dispatch(
          { kind: 'build', entry: 'app.ts', options: { target, name: 'Demo' } },
          {
            buildLinux: async (opts) => {
              seen['description'] = opts.description;
              return { appDir: '', tarball: '', deb: '' };
            },
            buildWindows: async (opts) => {
              seen['publisher'] = opts.publisher;
              return { appDir: '', exePath: '', zip: '' };
            },
          },
        );
      }
      return seen;
    };

    test('takes the first line of the description and the author name', async () => {
      expect(
        await captured({
          description: 'Takes notes.\nMore text.',
          author: 'Ada <ada@example.com>',
        }),
      ).toEqual({ description: 'Takes notes.', publisher: 'Ada' });
    });

    test('falls back to the app name for both', async () => {
      expect(await captured({})).toEqual({ description: 'Demo', publisher: 'Demo' });
    });
  },
);

describe("dispatch hands every builder the app's own version", () => {
  const originalCwd = process.cwd();
  let dir: string | undefined;

  afterEach(() => {
    process.chdir(originalCwd);
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  const versionFor = async (target: 'linux' | 'windows' | 'macos'): Promise<unknown> => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-build-version-'));
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '4.5.6' }));
    process.chdir(dir);
    let version: unknown;
    const code = await dispatch(
      { kind: 'build', entry: 'app.ts', options: { target, name: 'Demo' } },
      {
        buildLinux: async (opts) => {
          version = opts.version;
          return { appDir: '', tarball: '', deb: '' };
        },
        buildWindows: async (opts) => {
          version = opts.version;
          return { appDir: '', exePath: '', zip: '' };
        },
        buildMac: async (opts) => {
          version = opts.version;
          return '/tmp/Demo.app';
        },
      },
    );
    expect(code).toBe(0);
    return version;
  };

  test.skipIf(!linuxBuilds)('linux', async () => {
    expect(await versionFor('linux')).toBe('4.5.6');
  });

  test('windows', async () => {
    expect(await versionFor('windows')).toBe('4.5.6');
  });

  test.skipIf(currentPlatform() !== 'macos')('macos', async () => {
    expect(await versionFor('macos')).toBe('4.5.6');
  });
});

describe('dispatch builds the renderer apart from its dev output', () => {
  const originalCwd = process.cwd();
  let dir: string | undefined;

  afterEach(() => {
    process.chdir(originalCwd);
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
      dir = undefined;
    }
  });

  test("a dev session's leftovers in the outDir never reach the app", async () => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-build-renderer-'));
    mkdirSync(join(dir, 'src', 'renderer'), { recursive: true });
    mkdirSync(join(dir, 'dist', 'renderer'), { recursive: true });
    writeFileSync(join(dir, 'src', 'renderer', 'main.ts'), "document.title = 'built';\n");
    writeFileSync(join(dir, 'dist', 'renderer', 'logo-1a2b3c.png'), 'stale');
    writeFileSync(
      join(dir, 'bunmaska.config.ts'),
      "export default { renderer: { entry: 'src/renderer/main.ts' } };\n",
    );
    process.chdir(dir);
    let shipped: string[] = [];
    let rendererDir = '';
    await captureStdio(async () => {
      await dispatch(
        { kind: 'build', entry: 'app.ts', options: { target: 'windows', name: 'Demo' } },
        {
          buildWindows: async (opts) => {
            rendererDir = opts.rendererDir ?? '';
            shipped = readdirSync(rendererDir);
            return { appDir: '', exePath: '', zip: '' };
          },
        },
      );
    });
    expect(shipped).toEqual(['main.js']);
    expect(existsSync(rendererDir)).toBe(false);
    expect(existsSync(join(dir, 'dist', 'renderer', 'logo-1a2b3c.png'))).toBe(true);
  });
});
