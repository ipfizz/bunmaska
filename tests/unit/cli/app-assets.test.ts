import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import { describe, expect, test } from 'bun:test';
import type { PreloadBundler } from '../../../src/common/preload-bundle';
import {
  bundlePreloadAssets,
  copyAppAssets,
  isRuntimeAsset,
  sourceDirDefine,
  writeAppManifest,
} from '../../../src/cli/app-assets';
import { builtForOf } from '../../../src/common/manifest';
import {
  readManifest,
  resolveAppName,
  resolveAppVersion,
} from '../../../src/main/api/app-metadata';

describe('isRuntimeAsset', () => {
  test('keeps page, preload, styles, images and data', () => {
    for (const name of ['index.html', 'preload.js', 'styles.css', 'icon.PNG', 'data.json']) {
      expect(isRuntimeAsset(name)).toBe(true);
    }
  });

  test('rejects sources, keys, lockfiles and build outputs', () => {
    for (const name of [
      'main.ts',
      'component.tsx',
      'update-signing-key.pem',
      'app.key',
      'cert.p12',
      'bun.lock',
      'App-linux-x64.tar.gz',
      'app_1.0.0_amd64.deb',
      'app-stable-macos-arm64.tar.zst',
      'node_modules',
    ]) {
      expect(isRuntimeAsset(name)).toBe(false);
    }
  });
});

describe('writeAppManifest', () => {
  const read = (path: string): string | undefined =>
    existsSync(path) ? readFileSync(path, 'utf8') : undefined;

  /** What a compiled app built as 'Notes App' 2.0.1 from `project`'s package.json reads back. */
  const built = (project?: object) => {
    const root = mkdtempSync(join(tmpdir(), 'bunmaska-manifest-'));
    const destination = join(root, 'out');
    mkdirSync(destination);
    if (project !== undefined) {
      writeFileSync(join(root, 'package.json'), JSON.stringify(project));
    }
    writeAppManifest(destination, join(root, 'main.ts'), 'Notes App', '2.0.1');
    return readManifest(destination, read);
  };

  test("keeps the project's own name, so app.getName() and userData match dev", () => {
    expect(resolveAppName(built({ name: 'notes', version: '9.9.9' }))).toBe('notes');
    expect(resolveAppName(built({ name: 'notes', productName: 'Notes' }))).toBe('Notes');
    expect(resolveAppVersion(built({ name: 'notes', version: '9.9.9' }))).toBe('2.0.1');
  });

  test('falls back to the build name when the project names nothing', () => {
    expect(resolveAppName(built())).toBe('Notes App');
    expect(resolveAppVersion(built())).toBe('2.0.1');
  });

  test('records the bundle name and channel an update must be built for', () => {
    const root = mkdtempSync(join(tmpdir(), 'bunmaska-manifest-'));
    writeAppManifest(root, join(root, 'main.ts'), 'Notes App', '2.0.1', 'beta');
    const pkg: unknown = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
    expect(builtForOf(pkg)).toEqual({ name: 'Notes App', channel: 'beta' });
  });
});

describe('copyAppAssets', () => {
  /** A project folder holding `files` (path -> contents). */
  const project = (files: readonly string[]): string => {
    const root = mkdtempSync(join(tmpdir(), 'bunmaska-assets-'));
    for (const name of files) {
      mkdirSync(join(root, name, '..'), { recursive: true });
      writeFileSync(join(root, name), 'x');
    }
    return root;
  };
  const shipped = (destination: string): string[] =>
    readdirSync(destination, { recursive: true, withFileTypes: true })
      .filter((item) => item.isFile())
      .map((item) => relative(destination, join(item.parentPath, item.name)).split(sep).join('/'))
      .sort();

  test('copies sibling assets, not TS sources or the entry, even a .js one', () => {
    const root = project(['src/main.js', 'src/eval.ts', 'src/preload.js', 'src/index.html']);
    const destination = join(root, 'out');

    const report = copyAppAssets(join(root, 'src', 'main.js'), destination);

    expect(shipped(destination)).toEqual(['index.html', 'preload.js']);
    expect(report.copied.slice().sort()).toEqual(['index.html', 'preload.js']);
  });

  test('never ships keys, dotfiles, nested sources or earlier build outputs', () => {
    const root = project([
      'main.ts',
      'index.html',
      'update-signing-key.pem',
      '.env',
      'bun.lock',
      'App-linux-x64.tar.gz',
      'lib/secret.ts',
      'lib/style.css',
      'lib/.cache/page.html',
      'node_modules/x/index.js',
      'Old.app/Contents/Resources/page.html',
      'dist/linux-x64/App/usr/lib/app/package.json',
    ]);
    const destination = join(root, 'dist', 'macos-arm64', 'App.app', 'Contents', 'Resources');

    copyAppAssets(join(root, 'main.ts'), destination, {
      outputs: [join(root, 'dist', 'linux-x64')],
    });

    expect(shipped(destination)).toEqual(['index.html', 'lib/style.css']);
  });

  test("ships only the target's own native libraries", () => {
    const root = project(['main.ts', 'native/a.dylib', 'native/a.so', 'native/a.dll']);
    const destination = join(root, 'out');
    const report = copyAppAssets(join(root, 'main.ts'), destination, { target: 'linux' });
    expect(shipped(destination)).toEqual(['native/a.so']);
    // Left out by design, so not listed with the include advice.
    expect(report.leftOut).toEqual([]);
  });

  test('withholds data files named like credentials, unless the config includes them', () => {
    const root = project([
      'main.ts',
      'credentials.json',
      'serviceAccountKey.json',
      'client_secret_123.json',
      'token.json',
      'design-tokens.json',
    ]);
    const destination = join(root, 'out');

    const report = copyAppAssets(join(root, 'main.ts'), destination, {
      root,
      include: ['token.json'],
    });

    expect(shipped(destination)).toEqual(['design-tokens.json', 'token.json']);
    expect(report.withheld.slice().sort()).toEqual([
      'client_secret_123.json',
      'credentials.json',
      'serviceAccountKey.json',
    ]);
  });

  test('ships any type the config includes, drops what it excludes, and reports the rest', () => {
    const root = project([
      'src/main.ts',
      'src/data/seed.sqlite',
      'src/bin/ffmpeg',
      'src/fixtures/big.json',
      'src/README.md',
    ]);
    const destination = join(root, 'out');

    const report = copyAppAssets(join(root, 'src', 'main.ts'), destination, {
      root,
      include: ['src/data/*.sqlite', 'src/bin/ffmpeg'],
      exclude: ['src/fixtures/**'],
    });

    expect(shipped(destination)).toEqual(['bin/ffmpeg', 'data/seed.sqlite']);
    expect(report.leftOut).toEqual(['README.md']);
  });

  test('returns an empty report when the entry directory is absent', () => {
    expect(copyAppAssets('/no/such/dir/main.ts', tmpdir()).copied).toEqual([]);
  });
});

describe('sourceDirDefine', () => {
  test("bakes the entry folder's real path, the one Bun inlines as __dirname", () => {
    const root = mkdtempSync(join(tmpdir(), 'bunmaska-source-dir-'));
    mkdirSync(join(root, 'real dir', 'src'), { recursive: true });
    symlinkSync(join(root, 'real dir'), join(root, 'link'), 'junction');
    const [flag, define = ''] = sourceDirDefine(join(root, 'link', 'src', 'main.ts'));
    expect(flag).toBe('--define');
    const value = define.slice(define.indexOf(':') + 1);
    expect(JSON.parse(value)).toBe(realpathSync(join(root, 'real dir', 'src')));
  });
});

describe('bundlePreloadAssets', () => {
  const recordingBundler = (): PreloadBundler & { readonly bundled: string[] } => {
    const bundled: string[] = [];
    return {
      bundled,
      bundle: (path) => {
        bundled.push(path);
        return `BUNDLED ${path}`;
      },
    };
  };

  const tree = (files: Record<string, string>): string => {
    const root = mkdtempSync(join(tmpdir(), 'bunmaska-prebundle-'));
    for (const [path, contents] of Object.entries(files)) {
      mkdirSync(join(root, path, '..'), { recursive: true });
      writeFileSync(join(root, path), contents);
    }
    return root;
  };

  test('bundles every script whose path names a preload, at any depth, to the same path', () => {
    const root = tree({
      'src/main.ts': '',
      'src/preload/index.ts': '',
      'src/windows/settings-preload.js': '',
      'src/app.js': '',
    });
    const destination = join(root, 'out');
    const bundler = recordingBundler();

    const bundled = bundlePreloadAssets(join(root, 'src/main.ts'), destination, [], bundler);

    expect(bundled.sort()).toEqual([
      join('preload', 'index.ts'),
      join('windows', 'settings-preload.js'),
    ]);
    // A .ts preload never ships as an asset, so the bundle lands under its own name.
    expect(readFileSync(join(destination, 'preload', 'index.ts'), 'utf8')).toBe(
      `BUNDLED ${join(root, 'src/preload/index.ts')}`,
    );
    expect(existsSync(join(destination, 'app.js'))).toBe(false);
  });

  test('skips node_modules, dot directories, tests, type declarations and the build output', () => {
    const root = tree({
      'main.ts': '',
      'node_modules/x/preload.js': '',
      '.cache/preload.js': '',
      'preload.test.ts': '',
      'preload.d.ts': '',
      'dist/preload.js': '',
    });
    const bundler = recordingBundler();
    expect(bundlePreloadAssets(join(root, 'main.ts'), join(root, 'dist'), [], bundler)).toEqual([]);
    expect(bundler.bundled).toEqual([]);
  });

  test('bundles a configured preload whatever its name, and refuses one outside the entry folder', () => {
    const root = tree({ 'src/main.ts': '', 'src/bridge.js': '', 'other/bridge.js': '' });
    const destination = join(root, 'out');
    const entry = join(root, 'src/main.ts');
    const bundler = recordingBundler();

    expect(bundlePreloadAssets(entry, destination, [join(root, 'src/bridge.js')], bundler)).toEqual(
      ['bridge.js'],
    );
    expect(() =>
      bundlePreloadAssets(entry, destination, [join(root, 'other/bridge.js')], bundler),
    ).toThrow(/beside or below the entry/);
  });

  test('bundles for production, as the renderer build does', () => {
    const root = tree({ 'main.ts': '', 'preload.js': 'globalThis.mode = process.env.NODE_ENV;\n' });
    const destination = join(root, 'out');
    bundlePreloadAssets(join(root, 'main.ts'), destination);
    expect(readFileSync(join(destination, 'preload.js'), 'utf8')).toContain('"production"');
  });

  test('resolves preload imports from the source directory, not the copy', () => {
    const root = tree({
      'src/main.ts': '// entry',
      'src/helper.ts': "export const greet = () => 'hi-from-helper';\n",
      'src/preload.js': "import { greet } from './helper.ts';\nglobalThis.greeting = greet();\n",
    });
    const entry = join(root, 'src/main.ts');
    const destination = join(root, 'out');
    copyAppAssets(entry, destination);

    expect(bundlePreloadAssets(entry, destination)).toEqual(['preload.js']);
    expect(readFileSync(join(destination, 'preload.js'), 'utf8')).toContain('hi-from-helper');
  });
});
