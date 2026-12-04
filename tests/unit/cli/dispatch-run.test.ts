import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dispatch } from '../../../src/cli/index';
import { currentArch, currentPlatform } from '../../../src/common/platform';
import { captureStdio } from '../../helpers/capture-stdio';

const ID = `webkit-2-2.52.4-bunmaska1-${currentPlatform()}-${currentArch()}`;
const originalCwd = process.cwd();
let dir: string | undefined;
afterEach(() => {
  process.chdir(originalCwd);
  if (dir !== undefined) {
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

const runWithPin = async (
  webkit: string,
  fillStore: (store: string) => void = () => undefined,
): Promise<{ env: Readonly<Record<string, string>> | undefined; stderr: string }> => {
  dir = mkdtempSync(join(tmpdir(), 'bunmaska-dispatch-run-'));
  writeFileSync(join(dir, 'app.ts'), '');
  writeFileSync(
    join(dir, 'bunmaska.config.ts'),
    `export default { engine: { webkit: '${webkit}' } };\n`,
  );
  fillStore(join(dir, 'store'));
  process.chdir(dir);
  const savedStore = process.env['BUNMASKA_ENGINES_PATH'];
  process.env['BUNMASKA_ENGINES_PATH'] = join(dir, 'store');
  let env: Readonly<Record<string, string>> | undefined;
  try {
    const streams = await captureStdio(async () => {
      await dispatch(
        { kind: 'run', entry: 'app.ts', args: [] },
        {
          runApp: async (_entry, _args, deps) => {
            env = deps?.extraEnv;
            return 0;
          },
        },
      );
    });
    return { env, stderr: streams.err.join('') };
  } finally {
    if (savedStore === undefined) {
      delete process.env['BUNMASKA_ENGINES_PATH'];
    } else {
      process.env['BUNMASKA_ENGINES_PATH'] = savedStore;
    }
  }
};

/** Marks `id` installed in the run's store. */
const installed =
  (id: string) =>
  (store: string): void => {
    mkdirSync(join(store, id), { recursive: true });
    writeFileSync(join(store, id, 'INSTALLATION_COMPLETE'), '');
  };

// Windows has no system WebKit to fall back to: launchEnv refuses there (launch.test.ts).
const hasSystemWebKit = currentPlatform() !== 'windows';

describe('dispatch run forwards the engine pin', () => {
  test('a full engine id reaches the app under both names, so an inherited one never wins', async () => {
    const { env } = await runWithPin(ID, installed(ID));
    expect(env).toEqual({ BUNMASKA_ENGINE_ID: ID, BUNMASKA_WEBKIT_ID: ID });
  });

  test.skipIf(!hasSystemWebKit)(
    'a bare version warns and launches on the system WebKit',
    async () => {
      const { env, stderr } = await runWithPin('2.52.4');
      expect(env).toEqual({});
      expect(stderr).toContain('bunmaska run: engine pin "2.52.4" is not a full engine id');
    },
  );

  test.skipIf(!hasSystemWebKit)(
    "another machine's engine warns and launches on the system WebKit",
    async () => {
      const arch = currentArch() === 'x64' ? 'arm64' : 'x64';
      const { env, stderr } = await runWithPin(
        `webkit-2-2.52.4-bunmaska1-${currentPlatform()}-${arch}`,
      );
      expect(env).toEqual({});
      expect(stderr).toContain(`is built for ${currentPlatform()}-${arch}, not`);
    },
  );
});

describe('dispatch run with a Blink pin', () => {
  const blink = (arch: string = currentArch()) =>
    `cef-154.0.28-154.0.8037.58-bunmaska1-${currentPlatform()}-${arch}`;

  test('refuses to launch an uninstalled Blink engine as WebKit', async () => {
    const { env, stderr } = await runWithPin(blink());
    expect(env).toBeUndefined();
    expect(stderr).toContain(`bunmaska run: the Blink engine ${blink()} is not installed`);
  });

  test("refuses this OS's Blink engine built for the other arch", async () => {
    const other = blink(currentArch() === 'x64' ? 'arm64' : 'x64');
    const { env, stderr } = await runWithPin(other);
    expect(env).toBeUndefined();
    expect(stderr).toContain(`the Blink engine ${other} is built for`);
  });

  test('forwards an installed Blink engine', async () => {
    const { env } = await runWithPin(blink(), installed(blink()));
    expect(env).toEqual({ BUNMASKA_ENGINE_ID: blink(), BUNMASKA_WEBKIT_ID: blink() });
  });
});

describe('dispatch build --target linux with an engine pin', () => {
  // A Windows host refuses --target linux (BUILD_HOSTS).
  test.skipIf(currentPlatform() === 'windows')(
    'bakes the pin but warns that no Linux engine is on the feed',
    async () => {
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-dispatch-build-'));
      const pin = `webkitgtk-6.0-2.52.4-built1-linux-${currentArch()}`;
      writeFileSync(
        join(dir, 'bunmaska.config.ts'),
        `export default { engine: { webkit: '${pin}' } };\n`,
      );
      process.chdir(dir);
      let baked: string | undefined;
      const streams = await captureStdio(async () => {
        await dispatch(
          { kind: 'build', entry: 'app.ts', options: { target: 'linux' } },
          {
            buildLinux: async (opts) => {
              baked = opts.engineId;
              return { appDir: '', tarball: '', deb: '' };
            },
          },
        );
      });
      expect(baked).toBe(pin);
      expect(streams.err.join('')).toContain('no Linux engine is on the engine feed');
    },
  );
});

describe('dispatch build with a Blink pin', () => {
  // A Windows host refuses --target linux before it reads the pin (BUILD_HOSTS).
  test.skipIf(currentPlatform() === 'windows')(
    'refuses a Linux build that would bake a Blink engine',
    async () => {
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-dispatch-build-'));
      const pin = `cef-154.0.28-154.0.8037.58-bunmaska1-linux-${currentArch()}`;
      writeFileSync(
        join(dir, 'bunmaska.config.ts'),
        `export default { engine: { webkit: '${pin}' } };\n`,
      );
      process.chdir(dir);
      let built = false;
      let code: number | undefined;
      await captureStdio(async () => {
        code = await dispatch(
          { kind: 'build', entry: 'app.ts', options: { target: 'linux' } },
          {
            buildLinux: async () => {
              built = true;
              return { appDir: '', tarball: '', deb: '' };
            },
          },
        );
      });
      expect(code).toBe(1);
      expect(built).toBe(false);
    },
  );
});

describe('dispatch build on macOS', () => {
  test.skipIf(currentPlatform() !== 'macos')(
    'refuses a Blink pin that the .app would silently drop for the system WebKit',
    async () => {
      dir = mkdtempSync(join(tmpdir(), 'bunmaska-dispatch-build-'));
      const pin = `cef-154.0.28-154.0.8037.58-bunmaska1-macos-${currentArch()}`;
      writeFileSync(
        join(dir, 'bunmaska.config.ts'),
        `export default { engine: { webkit: '${pin}' } };\n`,
      );
      process.chdir(dir);
      let built = false;
      let code: number | undefined;
      const streams = await captureStdio(async () => {
        code = await dispatch(
          { kind: 'build', entry: 'app.ts', options: { target: 'macos' } },
          {
            buildMac: async () => {
              built = true;
              return '/tmp/Demo.app';
            },
          },
        );
      });
      expect(code).toBe(1);
      expect(built).toBe(false);
      expect(streams.err.join('')).toContain(`the Blink engine ${pin} runs under dev and run only`);
    },
  );
});

describe('dispatch run and dev check the entry before launching', () => {
  const inProject = (files: Record<string, string>): void => {
    dir = mkdtempSync(join(tmpdir(), 'bunmaska-dispatch-entry-'));
    for (const [name, contents] of Object.entries(files)) {
      writeFileSync(join(dir, name), contents);
    }
    process.chdir(dir);
  };

  test('a missing entry is refused, naming where it came from', async () => {
    inProject({ 'bunmaska.config.ts': "export default { entry: 'src/nope.ts' };\n" });
    const codes: number[] = [];
    const streams = await captureStdio(async () => {
      codes.push(await dispatch({ kind: 'run', entry: 'gone.ts', args: [] }));
      codes.push(await dispatch({ kind: 'dev' }));
    });
    expect(codes).toEqual([1, 1]);
    const stderr = streams.err.join('');
    expect(stderr).toContain('bunmaska run: gone.ts does not exist.');
    expect(stderr).toContain(
      'bunmaska dev: src/nope.ts does not exist (the "entry" in bunmaska.config.ts).',
    );
  });

  test.skipIf(!hasSystemWebKit)(
    "bunmaska . runs the folder's package.json main, as electron . does",
    async () => {
      inProject({ 'package.json': '{ "main": "main.js" }', 'main.js': '' });
      let ran: string | undefined;
      await dispatch(
        { kind: 'run', entry: '.', args: [] },
        {
          runApp: async (entry) => {
            ran = entry;
            return 0;
          },
        },
      );
      expect(ran).toBe('main.js');
    },
  );
});
