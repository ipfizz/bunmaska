import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  contentHash,
  parseUpdateManifest,
  serializeUpdateManifest,
} from '../../../src/common/manifest';
import { generateSigningKeyPair, verifyArtifact } from '../../../src/common/signature';
import {
  buildUpdateManifest,
  emitUpdateArtifact,
  type UpdateArtifactSpec,
} from '../../../src/cli/update-artifact';
import { settled } from '../../helpers/settled';

// Normalize host path separators so assertions hold on both POSIX and Windows.
const slash = (s: string): string => s.replaceAll('\\', '/');

const tmpDirs: string[] = [];
const makeTmpDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-artifact-'));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const spec = (outDir: string, bundlePath: string): UpdateArtifactSpec => ({
  bundlePath,
  outDir,
  name: 'My App',
  version: '2.1.0',
  channel: 'stable',
  os: 'macos',
  arch: 'arm64',
});

describe('buildUpdateManifest', () => {
  test('describes the artifact with its hash, size, and flat name', () => {
    const bytes = new Uint8Array([1, 2, 3, 4]);
    const manifest = buildUpdateManifest(spec('/out', '/build/My App.app'), bytes);
    expect(manifest).toEqual({
      name: 'My App',
      version: '2.1.0',
      channel: 'stable',
      os: 'macos',
      arch: 'arm64',
      hash: contentHash(bytes),
      size: 4,
      artifact: 'my-app-stable-macos-arm64.tar.zst',
    });
  });
});

describe('emitUpdateArtifact (injected seams)', () => {
  test('compresses the bundle and writes a matching update.json', async () => {
    const artifactBytes = new Uint8Array([9, 8, 7, 6, 5]);
    const writes = new Map<string, string>();
    const result = await emitUpdateArtifact(spec('/out', '/build/My App.app'), {
      tarZst: async (_bundle, outPath) => {
        expect(slash(outPath)).toBe('/out/my-app-stable-macos-arm64.tar.zst');
      },
      readBytes: () => artifactBytes,
      writeText: (path, text) => writes.set(slash(path), text),
    });
    expect(slash(result.artifactPath)).toBe('/out/my-app-stable-macos-arm64.tar.zst');
    expect(slash(result.manifestPath)).toBe('/out/update.json');
    expect(result.manifest.hash).toBe(contentHash(artifactBytes));
    // The written update.json round-trips back to the same manifest.
    expect(parseUpdateManifest(writes.get('/out/update.json') ?? '')).toEqual(result.manifest);
  });
});

describe('emitUpdateArtifact (real tar + zstd)', () => {
  test('produces a .tar.zst + update.json whose hash verifies', async () => {
    const root = makeTmpDir();
    const bundle = join(root, 'Demo.app');
    mkdirSync(bundle, { recursive: true });
    writeFileSync(join(bundle, 'payload.txt'), 'hello bunmaska update');
    const outDir = join(root, 'out');
    mkdirSync(outDir);

    const result = await emitUpdateArtifact({
      bundlePath: bundle,
      outDir,
      name: 'Demo',
      version: '1.2.3',
      channel: 'stable',
      os: 'macos',
      arch: 'arm64',
    });

    expect(existsSync(result.artifactPath)).toBe(true);
    expect(existsSync(result.manifestPath)).toBe(true);
    // The on-disk artifact's hash + size match what update.json claims.
    const bytes = readFileSync(result.artifactPath);
    expect(result.manifest.size).toBe(bytes.length);
    expect(result.manifest.hash).toBe(contentHash(bytes));
    expect(result.manifest.artifact).toBe('demo-stable-macos-arm64.tar.zst');
    // No stray uncompressed .tar left behind.
    expect(existsSync(result.artifactPath.replace(/\.zst$/, ''))).toBe(false);
    // The installer expects the bundle dir itself as the tar's top-level entry.
    const list = Bun.spawnSync(['tar', '-tf', '-'], { stdin: Bun.zstdDecompressSync(bytes) });
    expect(list.stdout.toString()).toContain('Demo.app/payload.txt');
  });
});

describe('emitUpdateArtifact signing', () => {
  const KEYS = generateSigningKeyPair();

  test('writes a detached .sig beside the artifact that verifyArtifact accepts', async () => {
    const artifactBytes = new Uint8Array([9, 8, 7, 6, 5]);
    const writes = new Map<string, string>();
    const result = await emitUpdateArtifact(
      { ...spec('/out', '/build/My App.app'), signingKeyPem: KEYS.privateKey },
      {
        tarZst: async () => undefined,
        readBytes: () => artifactBytes,
        writeText: (path, text) => writes.set(slash(path), text),
      },
    );
    expect(slash(result.sigPath ?? '')).toBe('/out/my-app-stable-macos-arm64.tar.zst.sig');
    const sig = (writes.get('/out/my-app-stable-macos-arm64.tar.zst.sig') ?? '').trim();
    expect(verifyArtifact(KEYS.publicKey, artifactBytes, sig)).toBe(true);
    // The signature must cover exactly the artifact bytes, not verify for others.
    expect(verifyArtifact(KEYS.publicKey, new Uint8Array([1]), sig)).toBe(false);
  });

  test('signs the exact update.json text into update.json.sig', async () => {
    const writes = new Map<string, string>();
    const result = await emitUpdateArtifact(
      { ...spec('/out', '/build/My App.app'), signingKeyPem: KEYS.privateKey },
      {
        tarZst: async () => undefined,
        readBytes: () => new Uint8Array([9, 8, 7]),
        writeText: (path, text) => writes.set(slash(path), text),
      },
    );
    expect(slash(result.manifestSigPath ?? '')).toBe('/out/update.json.sig');
    const manifestBytes = new TextEncoder().encode(writes.get('/out/update.json') ?? '');
    const sig = (writes.get('/out/update.json.sig') ?? '').trim();
    expect(verifyArtifact(KEYS.publicKey, manifestBytes, sig)).toBe(true);
  });

  test('an unusable signing key fails before any feed file is written', async () => {
    const writes = new Map<string, string>();
    expect(
      await settled(
        emitUpdateArtifact(
          { ...spec('/out', '/build/My App.app'), signingKeyPem: KEYS.publicKey },
          {
            tarZst: async () => undefined,
            readBytes: () => new Uint8Array([1]),
            writeText: (path, text) => writes.set(slash(path), text),
          },
        ),
      ),
    ).toThrow();
    expect([...writes.keys()]).toEqual([]);
  });

  test("refuses to replace another target's update.json in the same out dir", async () => {
    const writes = new Map<string, string>();
    const windowsFeed = serializeUpdateManifest(
      buildUpdateManifest(
        { ...spec('/out', '/build/My App'), os: 'windows', arch: 'x64' },
        new Uint8Array([1]),
      ),
    );
    const deps = {
      tarZst: async () => undefined,
      readBytes: () => new Uint8Array([1]),
      writeText: (path: string, text: string) => writes.set(slash(path), text),
      readText: (path: string) => (slash(path) === '/out/update.json' ? windowsFeed : undefined),
    };
    expect(await settled(emitUpdateArtifact(spec('/out', '/build/My App.app'), deps))).toThrow(
      /windows-x64 feed/,
    );
    expect([...writes.keys()]).toEqual([]);
  });

  test('without a signing key no .sig is written and sigPath is absent', async () => {
    const writes = new Map<string, string>();
    const result = await emitUpdateArtifact(spec('/out', '/build/My App.app'), {
      tarZst: async () => undefined,
      readBytes: () => new Uint8Array([1, 2]),
      writeText: (path, text) => writes.set(slash(path), text),
    });
    expect(result.sigPath).toBeUndefined();
    expect([...writes.keys()]).toEqual(['/out/update.json']);
  });
});
