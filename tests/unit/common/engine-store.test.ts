import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installFromDir, installFromSource } from '../../../src/common/engine-install';
import {
  assertSafeEngineId,
  enginesPath,
  engineDir,
  listInstalled,
  markerPath,
  verifyEngine,
} from '../../../src/common/engine-store';
import {
  fakeExtract,
  fakeSource,
  ID,
  ID2,
  makeEngineDir,
  slash,
} from '../../helpers/engine-fixtures';

const tmpDirs: string[] = [];
const makeTmpDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-store-'));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('enginesPath (env-driven default root)', () => {
  test('honors BUNMASKA_ENGINES_PATH first', () => {
    expect(enginesPath({ BUNMASKA_ENGINES_PATH: '/custom/engines' })).toBe('/custom/engines');
  });

  test('falls back to <BUNMASKA_HOME>/webkit', () => {
    expect(slash(enginesPath({ BUNMASKA_HOME: '/srv/bm' }))).toBe('/srv/bm/webkit');
  });

  test('defaults under the home dir when unset', () => {
    const path = enginesPath({ HOME: '/home/alice' });
    expect(slash(path).endsWith('/.bunmaska/webkit')).toBe(true);
  });
});

describe('path helpers', () => {
  test('engineDir / markerPath compose under the root', () => {
    expect(slash(engineDir('/r', ID))).toBe(`/r/${ID}`);
    expect(slash(markerPath('/r', ID))).toBe(`/r/${ID}/INSTALLATION_COMPLETE`);
  });
});

describe('assertSafeEngineId', () => {
  const root = '/store/webkit';

  test('accepts a well-formed engine id', () => {
    expect(() => assertSafeEngineId(root, ID)).not.toThrow();
  });

  test('rejects a name no app could pin', () => {
    expect(() => assertSafeEngineId(root, 'webkit-local')).toThrow(/not a valid engine-id/);
  });

  test('rejects separators, absolute paths, dot segments, and empties', () => {
    for (const id of ['../x', '..', '.', '', 'a/b', 'a\\b', '/abs/path', 'x/../../y']) {
      expect(() => assertSafeEngineId(root, id)).toThrow(/unsafe engine id/);
    }
  });
});

describe('listInstalled', () => {
  test('returns only marker-complete engine dirs', async () => {
    const root = makeTmpDir();
    await installFromSource(root, fakeSource(ID), { extract: fakeExtract });
    // A half-installed dir without the marker must be ignored.
    mkdirSync(engineDir(root, ID2), { recursive: true });
    expect(listInstalled(root)).toEqual([ID]);
  });
});

describe('verifyEngine', () => {
  test('ok for a well-formed installed engine', async () => {
    const root = makeTmpDir();
    await installFromDir(root, makeEngineDir(root, ID));
    expect(verifyEngine(root, ID)).toEqual({ id: ID, ok: true, problems: [] });
  });

  test('reports a missing soname lib', async () => {
    const root = makeTmpDir();
    await installFromDir(root, makeEngineDir(root, ID));
    rmSync(join(engineDir(root, ID), 'lib', 'libwebkitgtk-6.0.so.4'), { force: true });
    const result = verifyEngine(root, ID);
    expect(result.ok).toBe(false);
    expect(result.problems.join(' ')).toMatch(/missing lib/);
  });

  test('reports a not-installed engine', () => {
    const root = makeTmpDir();
    const result = verifyEngine(root, ID);
    expect(result.ok).toBe(false);
    expect(result.problems.length).toBeGreaterThan(0);
  });
});
