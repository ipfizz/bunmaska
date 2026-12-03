import { describe, expect, test } from 'bun:test';
import { compileArgs, numericVersion, resolveBuildEngineId } from '../../../src/cli/build-common';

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
