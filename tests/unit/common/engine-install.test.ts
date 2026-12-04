import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  installFromDir,
  installFromSource,
  type InstallSource,
  renameWithRetry,
} from '../../../src/common/engine-install';
import { engineDir, isInstalled, verifyEngine } from '../../../src/common/engine-store';
import { fakeExtract, fakeSource, ID, ID2, makeEngineDir } from '../../helpers/engine-fixtures';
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

describe('installFromSource', () => {
  test('extracts, then writes the INSTALLATION_COMPLETE marker LAST', async () => {
    const root = makeTmpDir();
    const order: string[] = [];
    await installFromSource(root, fakeSource(ID), {
      extract: async (bytes, dest) => {
        order.push('extract');
        await fakeExtract(bytes, dest);
      },
      onMarker: () => order.push('marker'),
    });
    expect(order).toEqual(['extract', 'marker']);
    expect(isInstalled(root, ID)).toBe(true);
    expect(existsSync(join(engineDir(root, ID), 'lib', 'libwebkitgtk-6.0.so.4'))).toBe(true);
  });

  test('rejects a hash mismatch and leaves NO engine dir behind', async () => {
    const root = makeTmpDir();
    const bad: InstallSource = { ...fakeSource(ID), expectedHash: 'deadbeefdeadbeef' };
    expect(await settled(installFromSource(root, bad, { extract: fakeExtract }))).toThrow(
      /integrity|hash/i,
    );
    expect(existsSync(engineDir(root, ID))).toBe(false);
  });

  test('is idempotent: a second install does not re-extract', async () => {
    const root = makeTmpDir();
    let extracts = 0;
    const deps = {
      extract: async (b: Uint8Array, d: string) => {
        extracts += 1;
        await fakeExtract(b, d);
      },
    };
    const first = await installFromSource(root, fakeSource(ID), deps);
    const second = await installFromSource(root, fakeSource(ID), deps);
    expect(first.installed).toBe(true);
    expect(second.installed).toBe(false);
    expect(extracts).toBe(1);
  });

  test('rejects an unsafe (path-traversal) id before touching the filesystem', async () => {
    const root = makeTmpDir();
    let extracted = false;
    const deps = {
      extract: async (b: Uint8Array, d: string) => {
        extracted = true;
        await fakeExtract(b, d);
      },
    };
    for (const id of ['../escape', '../../etc', 'a/b', '..', '.', '']) {
      expect(await settled(installFromSource(root, fakeSource(id), deps))).toThrow(
        /unsafe engine id/,
      );
    }
    expect(extracted).toBe(false);
  });

  test('rejects store-reserved ids (.links, __dirlock) before touching the filesystem', async () => {
    const root = makeTmpDir();
    let extracted = false;
    const deps = {
      extract: async (b: Uint8Array, d: string) => {
        extracted = true;
        await fakeExtract(b, d);
      },
    };
    for (const id of ['.links', '__dirlock', '.tmp-x', 'INSTALLATION_COMPLETE']) {
      expect(await settled(installFromSource(root, fakeSource(id), deps))).toThrow(
        /unsafe engine id/,
      );
    }
    expect(extracted).toBe(false);
  });

  test('refuses an artifact missing its declared soname, leaving nothing installed', async () => {
    const root = makeTmpDir();
    const extract = async (bytes: Uint8Array, dest: string): Promise<void> => {
      await fakeExtract(bytes, dest);
      rmSync(join(dest, 'lib'), { recursive: true });
    };
    expect(await settled(installFromSource(root, fakeSource(ID), { extract }))).toThrow(/soname/);
    expect(isInstalled(root, ID)).toBe(false);
  });

  test('rejects a substituted engine: extracted engine.json id must match the claimed id', async () => {
    const root = makeTmpDir();
    // A genuinely-signed OLDER artifact (its engine.json says ID2) served under ID's URL.
    const substituted: InstallSource = {
      ...fakeSource(ID2),
      id: ID,
      expectedHash: fakeSource(ID2).expectedHash,
    };
    expect(await settled(installFromSource(root, substituted, { extract: fakeExtract }))).toThrow(
      /different id/i,
    );
    // Neither the claimed nor the real dir is left behind, and the marker is not written.
    expect(isInstalled(root, ID)).toBe(false);
    expect(existsSync(engineDir(root, ID))).toBe(false);
  });

  test('two concurrent installs of the same id: exactly one wins, store stays intact', async () => {
    const root = makeTmpDir();
    const deps = { extract: fakeExtract };
    const [a, b] = await Promise.all([
      installFromSource(root, fakeSource(ID), deps),
      installFromSource(root, fakeSource(ID), deps),
    ]);
    expect([a.installed, b.installed].filter(Boolean)).toHaveLength(1);
    expect(isInstalled(root, ID)).toBe(true);
    expect(verifyEngine(root, ID).ok).toBe(true);
    // No orphaned staging dirs left behind.
    expect(readdirSync(root).some((n) => n.startsWith('.tmp-'))).toBe(false);
  });
});

describe('installFromDir', () => {
  test('copies a local engine tree in and marks it complete; idempotent', async () => {
    const root = makeTmpDir();
    const src = makeEngineDir(root, ID);
    const first = await installFromDir(root, src);
    expect(first).toEqual({ id: ID, installed: true });
    expect(isInstalled(root, ID)).toBe(true);
    expect(existsSync(join(engineDir(root, ID), 'lib', 'libwebkitgtk-6.0.so.4'))).toBe(true);

    const second = await installFromDir(root, src);
    expect(second).toEqual({ id: ID, installed: false });
  });

  test('refuses an engine whose declared soname is missing, leaving nothing installed', async () => {
    const root = makeTmpDir();
    const src = makeEngineDir(root, ID);
    rmSync(join(src, 'lib', 'libwebkitgtk-6.0.so.4'));
    expect(await settled(installFromDir(root, src))).toThrow(/libwebkitgtk-6\.0\.so\.4/);
    expect(isInstalled(root, ID)).toBe(false);
  });

  test('rejects a source dir with no readable engine.json', async () => {
    const root = makeTmpDir();
    const bogus = join(root, 'bogus');
    mkdirSync(bogus, { recursive: true });
    expect(await settled(installFromDir(root, bogus))).toThrow(/engine\.json/i);
  });

  test('accepts an engine.json written with a UTF-8 BOM (Windows tooling)', async () => {
    const root = makeTmpDir();
    const src = makeEngineDir(root, ID);
    const manifest = JSON.stringify({ id: ID, soname: 'libwebkitgtk-6.0.so.4' });
    writeFileSync(join(src, 'engine.json'), `\uFEFF${manifest}`);
    const result = await installFromDir(root, src);
    expect(result).toEqual({ id: ID, installed: true });
  });
});

describe('renameWithRetry', () => {
  const busyTwice = () => {
    let calls = 0;
    const rename = (): void => {
      calls += 1;
      if (calls < 3) {
        throw Object.assign(new Error('held by a scan'), { code: 'EPERM' });
      }
    };
    return { rename, calls: () => calls };
  };

  test('retries a Windows rename that an antivirus scan briefly holds', async () => {
    const fs = busyTwice();
    await renameWithRetry('a', 'b', { platform: 'win32', rename: fs.rename, delayMs: 0 });
    expect(fs.calls()).toBe(3);
  });

  test('fails at once off Windows, where the same error is real', async () => {
    const fs = busyTwice();
    expect(
      await settled(
        renameWithRetry('a', 'b', { platform: 'darwin', rename: fs.rename, delayMs: 0 }),
      ),
    ).toThrow('held by a scan');
    expect(fs.calls()).toBe(1);
  });
});
