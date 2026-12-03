import { describe, expect, test } from 'bun:test';
import { join, resolve } from 'node:path';
import {
  type AppEnvironment,
  buildAppEnvironment,
  defaultAppEnvironment,
  type EnvironmentDeps,
  resolveAppFile,
} from '../../../../src/main/api/app-environment';

/** Normalize host separators to POSIX so path comparisons match on any host. */
const slash = (s: string): string => s.replaceAll('\\', '/');

const deps = (overrides: Partial<EnvironmentDeps> = {}): EnvironmentDeps => ({
  platform: 'macos',
  home: '/Users/ada',
  temp: '/tmp',
  execPath: '/opt/homebrew/bin/bun',
  mainScript: '/proj/src/main.ts',
  cwd: '/proj',
  env: {},
  locale: 'en-US',
  readFile: (path) =>
    slash(path) === '/proj/package.json'
      ? JSON.stringify({ name: 'demo', version: '4.2.0' })
      : undefined,
  exit: () => undefined,
  relaunch: () => undefined,
  ...overrides,
});

const build = (overrides: Partial<EnvironmentDeps> = {}): AppEnvironment =>
  buildAppEnvironment(deps(overrides));

describe('buildAppEnvironment - manifest & appPath', () => {
  test('finds the manifest by walking up from the main script dir', () => {
    const env = build();
    expect(env.manifest?.name).toBe('demo');
    expect(env.manifest?.version).toBe('4.2.0');
    expect(slash(env.appPath)).toBe('/proj');
  });

  test('falls back to cwd as appPath when no manifest is found', () => {
    const env = build({ readFile: () => undefined });
    expect(env.manifest).toBeUndefined();
    expect(env.appPath).toBe('/proj');
  });

  test('uses cwd as the search root when there is no main script', () => {
    const env = build({
      mainScript: '',
      readFile: (p) => (slash(p) === '/proj/package.json' ? '{}' : undefined),
    });
    expect(slash(env.appPath)).toBe('/proj');
  });
});

describe('buildAppEnvironment - compiled binary', () => {
  const contents = '/Applications/Demo.app/Contents';
  const compiled = (files: Record<string, string>, execPath = `${contents}/MacOS/Demo`) =>
    build({
      execPath,
      mainScript: '/$bunfs/root/Demo',
      cwd: '/',
      readFile: (path) => files[slash(path)],
    });

  test("reads a .app's files, package.json included, from Contents/Resources", () => {
    const env = compiled({
      [`${contents}/Resources/package.json`]: JSON.stringify({
        productName: 'Demo',
        version: '1.2.0',
      }),
    });
    expect(slash(env.appPath)).toBe(`${contents}/Resources`);
    expect(env.manifest?.productName).toBe('Demo');
    expect(env.manifest?.version).toBe('1.2.0');
  });

  test('reads the files beside a binary that is not in a .app', () => {
    const env = compiled(
      { '/opt/demo/package.json': JSON.stringify({ version: '1.2.0' }) },
      '/opt/demo/demo',
    );
    expect(slash(env.appPath)).toBe('/opt/demo');
    expect(env.manifest?.version).toBe('1.2.0');
  });

  test('never adopts a package.json above the app folder', () => {
    const env = compiled({ '/Applications/package.json': JSON.stringify({ version: '9.9.9' }) });
    expect(env.manifest).toBeUndefined();
  });
});

describe('buildAppEnvironment - locale & languages', () => {
  test('normalizes the raw locale', () => {
    expect(build({ locale: 'en_US.UTF-8' }).locale).toBe('en-US');
  });

  test('derives preferred languages from the Linux environment', () => {
    const env = build({ platform: 'linux', env: { LANGUAGE: 'fr_FR:en_US' } });
    expect(env.preferredLanguages).toEqual(['fr-FR', 'en-US']);
  });

  test('ignores LANG off Linux, where the system locale is authoritative', () => {
    const env = build({ platform: 'macos', locale: 'fr-FR', env: { LANG: 'en_US.UTF-8' } });
    expect(env.preferredLanguages).toEqual(['fr-FR']);
  });

  test('falls back to the normalized locale when no language env is set', () => {
    expect(build({ locale: 'de-DE', env: {} }).preferredLanguages).toEqual(['de-DE']);
  });

  test('yields no languages when neither env nor locale is usable', () => {
    expect(build({ locale: 'C', env: {} }).preferredLanguages).toEqual([]);
  });
});

describe('buildAppEnvironment - isPackaged', () => {
  test('is false when launched via the bun dev runner', () => {
    expect(build({ execPath: '/opt/homebrew/bin/bun' }).isPackaged).toBe(false);
  });

  test('is false under bun.exe on Windows', () => {
    const env = build({
      execPath: 'C:\\Users\\ada\\.bun\\bin\\bun.exe',
      mainScript: 'C:\\proj\\src\\main.ts',
    });
    expect(env.isPackaged).toBe(false);
  });

  test('is true for a compiled binary', () => {
    const env = build({ execPath: '/opt/demo/demo', mainScript: '/$bunfs/root/demo' });
    expect(env.isPackaged).toBe(true);
  });

  test('is true for a compiled Windows binary', () => {
    const env = build({ execPath: 'C:\\Demo\\demo.exe', mainScript: 'B:\\~BUN\\root\\demo.exe' });
    expect(env.isPackaged).toBe(true);
  });
});

describe('buildAppEnvironment - passthrough', () => {
  test('carries home/temp/execPath/env/exit through', () => {
    let exited = -1;
    const env = build({
      exit: (code) => {
        exited = code;
      },
    });
    expect(env.home).toBe('/Users/ada');
    expect(env.temp).toBe('/tmp');
    env.exit(3);
    expect(exited).toBe(3);
  });

  test('carries the relaunch hook through', () => {
    const calls: Array<[string, string[]]> = [];
    const env = build({
      relaunch: (execPath, args) => {
        calls.push([execPath, args]);
      },
    });
    env.relaunch('/bin/app', ['--flag']);
    expect(calls).toEqual([['/bin/app', ['--flag']]]);
  });
});

describe('resolveAppFile', () => {
  const APP = resolve('/Applications/Demo.app/Contents/MacOS');

  test('resolves a relative path against the app path, not the working directory', () => {
    expect(resolveAppFile('index.html', APP)).toBe(join(APP, 'index.html'));
    expect(resolveAppFile('pages/settings.html', APP)).toBe(join(APP, 'pages', 'settings.html'));
  });

  test('leaves an absolute path outside the app alone', () => {
    const page = resolve('/Users/ada/page.html');
    expect(resolveAppFile(page, APP)).toBe(page);
  });

  test("maps Bun's embedded filesystem (a compiled import.meta.dir) onto the shipped files", () => {
    expect(resolveAppFile('/$bunfs/root/preload.js', APP)).toBe(join(APP, 'preload.js'));
    expect(resolveAppFile('/$bunfs/root/pages/a.html', APP)).toBe(join(APP, 'pages', 'a.html'));
    expect(resolveAppFile('/$bunfs/root', APP)).toBe(APP);
  });

  test("maps Windows' embedded filesystem with either separator", () => {
    expect(resolveAppFile('B:\\~BUN\\root\\preload.js', APP)).toBe(join(APP, 'preload.js'));
    expect(resolveAppFile('B:/~BUN/root/pages/a.html', APP)).toBe(join(APP, 'pages', 'a.html'));
  });

  test("maps the build's entry folder (a compiled __dirname) onto the shipped files", () => {
    const source = resolve('/Users/dev/notes/src');
    expect(resolveAppFile(join(source, 'preload.js'), APP, source)).toBe(join(APP, 'preload.js'));
    expect(resolveAppFile(join(source, 'pages', 'a.html'), APP, source)).toBe(
      join(APP, 'pages', 'a.html'),
    );
  });

  test("leaves a path outside the build's entry folder alone, since it never shipped", () => {
    const source = resolve('/Users/dev/notes/src');
    for (const outside of [
      resolve(source, '../assets/a.png'),
      resolve('/Users/dev/notes/src2/a'),
    ]) {
      expect(resolveAppFile(outside, APP, source)).toBe(outside);
    }
  });
});

describe('defaultAppEnvironment - entry', () => {
  test('reads the entry from Bun.main, not the argv bootstrap rewrites', () => {
    const saved = process.argv;
    process.argv = ['bun', '/$bunfs/root/Demo'];
    try {
      expect(defaultAppEnvironment().isPackaged).toBe(false);
    } finally {
      process.argv = saved;
    }
  });
});

describe('defaultAppEnvironment - relaunch', () => {
  test('spawns ahead of exit listeners registered earlier', () => {
    const earlier = (): void => undefined;
    process.on('exit', earlier);
    const before = new Set(process.listeners('exit'));
    defaultAppEnvironment().relaunch('/bin/true', []);
    const added = process.listeners('exit').filter((listener) => !before.has(listener));
    try {
      expect(added).toHaveLength(1);
      expect(process.listeners('exit')[0]).toBe(added[0]);
    } finally {
      for (const listener of [earlier, ...added]) {
        process.removeListener('exit', listener);
      }
    }
  });
});
