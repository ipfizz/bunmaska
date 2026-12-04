import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { contentHash } from '../../../src/common/manifest';
import { generateSigningKeyPair, signArtifact } from '../../../src/common/signature';
import { engineDir, isInstalled } from '../../../src/common/engine-store';
import {
  DEFAULT_ENGINE_FEED_URL,
  engineFeedArtifactUrl,
  installFromUrl,
  MAX_ENGINE_ARTIFACT_BYTES,
  MAX_ENGINE_TEXT_BYTES,
  parseRemoteManifest,
  type RemoteFetch,
} from '../../../src/cli/engine-remote';
import { settled } from '../../helpers/settled';

const ID = 'webkitgtk-6.0-2.52.4-bunmaska1-linux-x64';

const tmpDirs: string[] = [];
const makeTmpDir = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'bunmaska-remote-'));
  tmpDirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** Build a real `.tar.zst` of an engine tree (lib/ + engine.json). */
const buildArtifact = async (parent: string): Promise<Uint8Array> => {
  const src = join(parent, 'engine-src');
  mkdirSync(join(src, 'lib'), { recursive: true });
  writeFileSync(join(src, 'lib', 'libwebkitgtk-6.0.so.4'), 'PRETEND-SO');
  writeFileSync(
    join(src, 'engine.json'),
    JSON.stringify({ id: ID, soname: 'libwebkitgtk-6.0.so.4' }),
  );
  const tar = Bun.spawn(['tar', '-cf', '-', '-C', src, '.'], { stdout: 'pipe' });
  const tarBytes = new Uint8Array(await new Response(tar.stdout).arrayBuffer());
  await tar.exited;
  return Bun.zstdCompressSync(tarBytes);
};

/** A fixture feed: maps the three artifact URLs to their bytes. */
const fixtureFeed = (
  artifact: Uint8Array,
  manifestText: string,
  signature: string,
): RemoteFetch => {
  const base = 'https://feed.example/webkit.tar.zst';
  return async (url) => {
    if (url === base) return artifact;
    if (url === `${base}.json`) return new TextEncoder().encode(manifestText);
    if (url === `${base}.sig`) return new TextEncoder().encode(signature);
    throw new Error(`unexpected url ${url}`);
  };
};

describe('engineFeedArtifactUrl', () => {
  test('maps an id to <feed>/<id>.tar.zst on the official feed by default', () => {
    expect(engineFeedArtifactUrl(ID)).toBe(`${DEFAULT_ENGINE_FEED_URL}/${ID}.tar.zst`);
  });

  test('uses a custom feed base and tolerates a trailing slash', () => {
    expect(engineFeedArtifactUrl(ID, 'https://mirror.example/e/')).toBe(
      `https://mirror.example/e/${ID}.tar.zst`,
    );
  });
});

describe('parseRemoteManifest', () => {
  test('requires id + hash strings', () => {
    expect(parseRemoteManifest('{"id":"x","hash":"abc"}')).toEqual({ id: 'x', hash: 'abc' });
    expect(() => parseRemoteManifest('{"id":"x"}')).toThrow(/hash/);
    expect(() => parseRemoteManifest('not json')).toThrow(/JSON/);
  });
});

describe('installFromUrl', () => {
  const base = 'https://feed.example/webkit.tar.zst';

  test('verifies the signature + hash, extracts, and installs from a feed', async () => {
    const root = makeTmpDir();
    const work = makeTmpDir();
    const artifact = await buildArtifact(work);
    const hash = contentHash(artifact);
    const { publicKey, privateKey } = generateSigningKeyPair();
    const manifest = JSON.stringify({ id: ID, hash });
    const sig = signArtifact(privateKey, artifact);

    const result = await installFromUrl(root, base, publicKey, {
      fetch: fixtureFeed(artifact, manifest, sig),
    });
    expect(result).toEqual({ id: ID, installed: true });
    expect(isInstalled(root, ID)).toBe(true);
    expect(existsSync(join(engineDir(root, ID), 'lib', 'libwebkitgtk-6.0.so.4'))).toBe(true);
  });

  test('keeps a query token on the manifest and signature requests', async () => {
    const root = makeTmpDir();
    const artifact = await buildArtifact(makeTmpDir());
    const { publicKey, privateKey } = generateSigningKeyPair();
    const files = new Map<string, Uint8Array>([
      ['https://feed.example/webkit.tar.zst?t=1', artifact],
      [
        'https://feed.example/webkit.tar.zst.json?t=1',
        new TextEncoder().encode(JSON.stringify({ id: ID, hash: contentHash(artifact) })),
      ],
      [
        'https://feed.example/webkit.tar.zst.sig?t=1',
        new TextEncoder().encode(signArtifact(privateKey, artifact)),
      ],
    ]);
    const fetch: RemoteFetch = async (url) => {
      const bytes = files.get(url);
      if (bytes === undefined) {
        throw new Error(`unexpected url ${url}`);
      }
      return bytes;
    };
    const result = await installFromUrl(root, `${base}?t=1`, publicKey, { fetch });
    expect(result).toEqual({ id: ID, installed: true });
  });

  test('rejects a bad signature BEFORE extracting (no engine dir created)', async () => {
    const root = makeTmpDir();
    const work = makeTmpDir();
    const artifact = await buildArtifact(work);
    const hash = contentHash(artifact);
    const right = generateSigningKeyPair();
    const wrong = generateSigningKeyPair();
    const manifest = JSON.stringify({ id: ID, hash });
    const sig = signArtifact(wrong.privateKey, artifact); // signed by the WRONG key

    expect(
      await settled(
        installFromUrl(root, base, right.publicKey, {
          fetch: fixtureFeed(artifact, manifest, sig),
        }),
      ),
    ).toThrow(/signature/i);
    expect(existsSync(engineDir(root, ID))).toBe(false);
  });

  test('rejects a hash mismatch even when the signature is valid', async () => {
    const root = makeTmpDir();
    const work = makeTmpDir();
    const artifact = await buildArtifact(work);
    const { publicKey, privateKey } = generateSigningKeyPair();
    const manifest = JSON.stringify({ id: ID, hash: 'deadbeefdeadbeef' }); // wrong hash
    const sig = signArtifact(privateKey, artifact);

    expect(
      await settled(
        installFromUrl(root, base, publicKey, { fetch: fixtureFeed(artifact, manifest, sig) }),
      ),
    ).toThrow(/integrity|hash/i);
    expect(existsSync(engineDir(root, ID))).toBe(false);
  });

  test('fetches the small signed files before the artifact, each with a byte cap', async () => {
    const root = makeTmpDir();
    const artifact = await buildArtifact(makeTmpDir());
    const { publicKey, privateKey } = generateSigningKeyPair();
    const manifest = JSON.stringify({ id: ID, hash: contentHash(artifact) });
    const feed = fixtureFeed(artifact, manifest, signArtifact(privateKey, artifact));
    const calls: [string, number][] = [];
    const fetch: RemoteFetch = (url, maxBytes) => {
      calls.push([url, maxBytes]);
      return feed(url, maxBytes);
    };
    await installFromUrl(root, base, publicKey, { fetch });
    expect(calls).toEqual([
      [`${base}.json`, MAX_ENGINE_TEXT_BYTES],
      [`${base}.sig`, MAX_ENGINE_TEXT_BYTES],
      [base, MAX_ENGINE_ARTIFACT_BYTES],
    ]);
  });

  test('refuses a feed serving another id than the one asked for, before the download', async () => {
    const root = makeTmpDir();
    const artifact = await buildArtifact(makeTmpDir());
    const { publicKey, privateKey } = generateSigningKeyPair();
    const manifest = JSON.stringify({ id: ID, hash: contentHash(artifact) });
    const feed = fixtureFeed(artifact, manifest, signArtifact(privateKey, artifact));
    const fetched: string[] = [];
    const fetch: RemoteFetch = (url, maxBytes) => {
      fetched.push(url);
      return feed(url, maxBytes);
    };
    const asked = 'webkitgtk-6.0-2.52.5-bunmaska1-linux-x64';

    expect(
      await settled(installFromUrl(root, base, publicKey, { fetch, expectedId: asked })),
    ).toThrow(asked);
    expect(fetched).toEqual([`${base}.json`]);
    expect(isInstalled(root, ID)).toBe(false);
  });

  // The .sig covers the artifact bytes, NOT the .json, so a hostile feed can pair
  // a validly-signed artifact with a traversal id. The store guard must still refuse.
  test('rejects a path-traversal id even when the signature is valid', async () => {
    const root = makeTmpDir();
    const work = makeTmpDir();
    const artifact = await buildArtifact(work);
    const hash = contentHash(artifact);
    const { publicKey, privateKey } = generateSigningKeyPair();
    const manifest = JSON.stringify({ id: '../pwned', hash });
    const sig = signArtifact(privateKey, artifact);

    expect(
      await settled(
        installFromUrl(root, base, publicKey, { fetch: fixtureFeed(artifact, manifest, sig) }),
      ),
    ).toThrow(/unsafe engine id/);
    expect(existsSync(join(root, '..', 'pwned'))).toBe(false);
  });
});
