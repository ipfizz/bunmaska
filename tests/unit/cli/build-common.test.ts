import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  appSlug,
  assertIcon,
  compileArgs,
  numericVersion,
  replaceBuildDir,
  resolveBuildEngineId,
} from '../../../src/cli/build-common';
import { makeTinyPng } from '../../fixtures/tiny-png';

const ENGINE_ID = 'webkitgtk-6.0-2.52.4-bunmaska1-linux-x64';

describe('numericVersion', () => {
  test('strips a prerelease tag to the numeric core (the VERSIONINFO need)', () => {
    expect(numericVersion('0.1.0-alpha.2')).toBe('0.1.0');
  });

  test('passes a clean x.y.z through', () => {
    expect(numericVersion('1.2.3')).toBe('1.2.3');
  });

  test('zero-pads short versions to three segments', () => {
    expect(numericVersion('1.2')).toBe('1.2.0');
    expect(numericVersion('2')).toBe('2.0.0');
  });

  test('drops +build metadata and any 4th segment', () => {
    expect(numericVersion('1.0.0+build.5')).toBe('1.0.0');
    expect(numericVersion('3.4.5.6')).toBe('3.4.5');
  });

  test('substitutes zero for a non-numeric segment', () => {
    expect(numericVersion('x.y.z')).toBe('0.0.0');
  });
});

describe('resolveBuildEngineId', () => {
  const linuxX64 = { os: 'linux', arch: 'x64' } as const;

  test('passes a full engine-id for the build target through', () => {
    expect(resolveBuildEngineId(ENGINE_ID, linuxX64)).toBe(ENGINE_ID);
  });

  test('maps absent / system to the system sentinel', () => {
    expect(resolveBuildEngineId(undefined, linuxX64)).toBe('system');
    expect(resolveBuildEngineId('system', linuxX64)).toBe('system');
  });

  test('downgrades a bare upstream version to system (catalog is a follow-up)', () => {
    expect(resolveBuildEngineId('2.52.4', linuxX64)).toBe('system');
  });

  test('downgrades an engine built for another OS or architecture to system', () => {
    expect(resolveBuildEngineId(ENGINE_ID, { os: 'windows', arch: 'x64' })).toBe('system');
    expect(resolveBuildEngineId(ENGINE_ID, { os: 'linux', arch: 'arm64' })).toBe('system');
  });
});

describe('compileArgs', () => {
  test('never lets a built app load .env or bunfig.toml from the folder it starts in', () => {
    const args = compileArgs('entry.ts', 'App');
    expect(args).toContain('--no-compile-autoload-dotenv');
    expect(args).toContain('--no-compile-autoload-bunfig');
  });
});

describe('replaceBuildDir', () => {
  const folder = (files: readonly string[]): string => {
    const dir = join(mkdtempSync(join(tmpdir(), 'bunmaska-replace-')), 'My App');
    for (const file of files) {
      mkdirSync(join(dir, file, '..'), { recursive: true });
      writeFileSync(join(dir, file), 'x');
    }
    return dir;
  };

  test('empties an earlier build, which holds the marker', () => {
    const dir = folder(['engine.id', 'stale.html']);
    replaceBuildDir(dir, join(dir, 'engine.id'));
    expect(readdirSync(dir)).toEqual([]);
  });

  test('refuses a folder the build did not write, and leaves it alone', () => {
    const dir = folder(['notes.txt']);
    expect(() => replaceBuildDir(dir, join(dir, 'engine.id'))).toThrow(/not an earlier build/);
    expect(existsSync(join(dir, 'notes.txt'))).toBe(true);
  });

  test('creates a missing folder', () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'bunmaska-replace-')), 'new', 'My App');
    replaceBuildDir(dir, join(dir, 'engine.id'));
    expect(readdirSync(dir)).toEqual([]);
  });
});

describe('assertIcon', () => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-icon-'));
  const icon = (name: string, bytes: Uint8Array | string): string => {
    writeFileSync(join(dir, name), bytes);
    return join(dir, name);
  };

  test('accepts a file of a type the target ships, by its bytes', () => {
    expect(() => assertIcon(icon('logo.png', makeTinyPng()), 'linux')).not.toThrow();
    expect(() =>
      assertIcon(icon('logo.ico', new Uint8Array([0, 0, 1, 0, 1])), 'windows'),
    ).not.toThrow();
  });

  test('refuses a missing file, a type the target cannot use, and bytes of another type', () => {
    expect(() => assertIcon(join(dir, 'gone.png'), 'linux')).toThrow(/not found/);
    expect(() => assertIcon(icon('logo.icns', 'icns....'), 'linux')).toThrow(/\.png/);
    expect(() => assertIcon(icon('fake.png', 'not an image'), 'macos')).toThrow(/not a PNG/);
  });
});

describe('appSlug', () => {
  test('slugs a Latin name', () => {
    expect(appSlug('My App', undefined)).toBe('my-app');
  });

  test("names an app with no Latin letters after its id, so two such apps never share 'app'", () => {
    expect(appSlug('Заметки', 'com.example.notes')).toBe('notes');
    expect(appSlug('笔记', 'org.example.Jot')).toBe('jot');
  });

  test('refuses such a name without an id, naming the fix', () => {
    expect(() => appSlug('Заметки', undefined)).toThrow(/--id/);
  });
});
