import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installFromSource } from '../../../src/common/engine-install';
import { gc, linkApp, linkPath, readLinks, unlinkApp } from '../../../src/common/engine-links';
import { engineDir, isInstalled } from '../../../src/common/engine-store';
import { fakeExtract, fakeSource, ID, ID2, slash } from '../../helpers/engine-fixtures';
import { settled } from '../../helpers/settled';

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

describe('linkPath', () => {
  test('is a stable hash under .links', () => {
    expect(linkPath('/r', '/opt/App')).toBe(linkPath('/r', '/opt/App'));
    expect(linkPath('/r', '/opt/App')).not.toBe(linkPath('/r', '/opt/Other'));
    expect(slash(linkPath('/r', '/opt/App')).startsWith('/r/.links/')).toBe(true);
  });
});

describe('links (refcount source of truth)', () => {
  test('linkApp / readLinks / unlinkApp round-trip', () => {
    const root = makeTmpDir();
    linkApp(root, '/opt/MyApp', ID);
    linkApp(root, '/opt/OtherApp', ID2);
    const links = readLinks(root).sort((a, b) => a.app.localeCompare(b.app));
    expect(links).toEqual([
      { app: '/opt/MyApp', engine: ID },
      { app: '/opt/OtherApp', engine: ID2 },
    ]);
    unlinkApp(root, '/opt/MyApp');
    expect(readLinks(root)).toEqual([{ app: '/opt/OtherApp', engine: ID2 }]);
  });
});

describe('gc', () => {
  test('keeps referenced engines, removes the rest, honors dry-run', async () => {
    const root = makeTmpDir();
    await installFromSource(root, fakeSource(ID), { extract: fakeExtract });
    await installFromSource(root, fakeSource(ID2), { extract: fakeExtract });
    linkApp(root, '/opt/MyApp', ID); // only ID is referenced

    const dry = await gc(root, { exists: () => true, dryRun: true });
    expect(dry.removed).toEqual([ID2]);
    expect(isInstalled(root, ID2)).toBe(true); // dry-run deletes nothing

    const real = await gc(root, { exists: () => true });
    expect(real.kept).toEqual([ID]);
    expect(real.removed).toEqual([ID2]);
    expect(isInstalled(root, ID)).toBe(true);
    expect(isInstalled(root, ID2)).toBe(false);
  });

  test('an interrupted removal never leaves an engine looking installed', async () => {
    const root = makeTmpDir();
    await installFromSource(root, fakeSource(ID), { extract: fakeExtract });
    const remove = (path: string): void => {
      if (path === engineDir(root, ID)) {
        throw new Error('interrupted');
      }
      rmSync(path, { recursive: true, force: true });
    };
    expect(await settled(gc(root, { exists: () => true, remove }))).toThrow('interrupted');
    expect(isInstalled(root, ID)).toBe(false);
  });

  test('reclaims interrupted installs: old staging dirs and marker-less engine dirs', async () => {
    const root = makeTmpDir();
    for (const name of ['.tmp-old', '.tmp-new', ID2]) {
      mkdirSync(join(root, name, 'lib'), { recursive: true });
    }
    const hourAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(join(root, '.tmp-old'), hourAgo, hourAgo);
    const result = await gc(root, { exists: () => true });
    expect(existsSync(join(root, '.tmp-old'))).toBe(false);
    expect(existsSync(join(root, '.tmp-new'))).toBe(true); // may be an install in progress
    expect(existsSync(engineDir(root, ID2))).toBe(false);
    expect(result.removed).toEqual([ID2]);
  });

  test('refuses to run when a link is unreadable, rather than freeing its engine', async () => {
    const root = makeTmpDir();
    await installFromSource(root, fakeSource(ID), { extract: fakeExtract });
    linkApp(root, '/opt/MyApp', ID);
    writeFileSync(linkPath(root, '/opt/MyApp'), '{"app":"/opt/My'); // torn write
    expect(await settled(gc(root, { exists: () => true }))).toThrow(/unreadable/);
    expect(isInstalled(root, ID)).toBe(true);
  });

  test('ignores a link write still in progress', async () => {
    const root = makeTmpDir();
    linkApp(root, '/opt/MyApp', ID);
    writeFileSync(`${linkPath(root, '/opt/MyApp')}.123.tmp`, '{"app":');
    expect(readLinks(root)).toEqual([{ app: '/opt/MyApp', engine: ID }]);
    expect(await gc(root, { exists: () => true })).toBeDefined();
  });

  test('drops links whose app no longer exists, freeing its engine', async () => {
    const root = makeTmpDir();
    await installFromSource(root, fakeSource(ID), { extract: fakeExtract });
    linkApp(root, '/opt/GoneApp', ID);
    const result = await gc(root, { exists: (p) => p !== '/opt/GoneApp' });
    expect(result.droppedLinks).toBe(1);
    expect(result.removed).toEqual([ID]);
    expect(readLinks(root)).toEqual([]);
  });
});
