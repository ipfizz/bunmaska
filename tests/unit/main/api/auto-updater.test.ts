import { describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  AutoUpdaterImpl,
  MAX_COMPRESSED_ARTIFACT_BYTES,
} from '../../../../src/main/api/auto-updater';
import {
  type AutoUpdaterDeps,
  type StagedUpdate,
  stageDirFor,
  stageUpdate,
} from '../../../../src/main/api/update-feed';
import {
  contentHash,
  serializeUpdateManifest,
  type UpdateManifest,
} from '../../../../src/common/manifest';
import { generateSigningKeyPair, signArtifact } from '../../../../src/common/signature';
import { settled } from '../../../helpers/settled';

const ARTIFACT = new Uint8Array([10, 20, 30, 40, 50, 60, 70, 80]);
const ARTIFACT_HASH = contentHash(ARTIFACT);
const TAR = new Uint8Array([1, 2, 3]);

// The publisher's release key. A downloaded artifact's `.sig` must verify against
// its public half, so the feed serves a `.sig` signed by the private half.
const KEYS = generateSigningKeyPair();
const SIG = signArtifact(KEYS.privateKey, ARTIFACT);
const FEED = { url: 'https://feed', publicKey: KEYS.publicKey };

const manifest = (version: string): UpdateManifest => ({
  name: 'My App',
  version,
  channel: 'stable',
  os: 'macos',
  arch: 'arm64',
  hash: ARTIFACT_HASH,
  size: ARTIFACT.length,
  artifact: 'my-app-stable-macos-arm64.tar.zst',
});

/** A feed serving `m` as update.json, signed by the publisher key, plus the artifact `.sig`. */
const signedFeed =
  (m: UpdateManifest, manifestSignedAs: UpdateManifest = m) =>
  async (url: string): Promise<string> => {
    if (url.endsWith('update.json.sig')) {
      const signed = new TextEncoder().encode(serializeUpdateManifest(manifestSignedAs));
      return signArtifact(KEYS.privateKey, signed);
    }
    return url.endsWith('.sig') ? SIG : serializeUpdateManifest(m);
  };

type Harness = {
  updater: AutoUpdaterImpl;
  staged: StagedUpdate[];
  decompressed: Uint8Array[];
  events: string[];
};

const makeUpdater = (overrides: Partial<AutoUpdaterDeps>, feedVersion = '2.0.0'): Harness => {
  const staged: StagedUpdate[] = [];
  const decompressed: Uint8Array[] = [];
  const events: string[] = [];
  const deps: Partial<AutoUpdaterDeps> = {
    fetchText: signedFeed(manifest(feedVersion)),
    fetchBytes: async () => ARTIFACT,
    currentVersion: () => '1.0.0',
    currentOs: () => 'macos',
    currentArch: () => 'arm64',
    decompress: async (bytes) => {
      decompressed.push(bytes);
      return TAR;
    },
    stage: async (_tar, m) => `/tmp/bunmaska-update-${m.hash}.tar`,
    install: (s) => {
      staged.push(s);
    },
    ...overrides,
  };
  const updater = new AutoUpdaterImpl(deps);
  for (const name of [
    'checking-for-update',
    'update-available',
    'update-not-available',
    'update-downloaded',
  ]) {
    updater.on(name, () => events.push(name));
  }
  updater.on('error', () => events.push('error'));
  return { updater, staged, decompressed, events };
};

describe('autoUpdater.setFeedURL / getFeedURL', () => {
  test('accepts a string or an options object', () => {
    const { updater } = makeUpdater({});
    updater.setFeedURL('https://feed/stable');
    expect(updater.getFeedURL()).toBe('https://feed/stable');
    updater.setFeedURL({ url: 'https://feed/canary' });
    expect(updater.getFeedURL()).toBe('https://feed/canary');
  });

  test('rejects an empty url', () => {
    const { updater } = makeUpdater({});
    expect(() => updater.setFeedURL('')).toThrow(/non-empty url/);
  });

  test('rejects a non-HTTPS feed url', () => {
    const { updater } = makeUpdater({});
    expect(() => updater.setFeedURL('http://evil.example/feed')).toThrow(/https/i);
  });

  test('rejects a malformed url', () => {
    const { updater } = makeUpdater({});
    expect(() => updater.setFeedURL('not a url')).toThrow(/invalid url/i);
  });

  test('rejects a publicKey that is not a PEM Ed25519 public key', () => {
    const { updater } = makeUpdater({});
    const ecKey = generateKeyPairSync('ec', {
      namedCurve: 'P-256',
      publicKeyEncoding: { type: 'spki', format: 'pem' },
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    }).publicKey;
    for (const publicKey of ['not a pem', KEYS.publicKey.replaceAll('\n', ''), ecKey]) {
      expect(() => updater.setFeedURL({ url: 'https://feed', publicKey })).toThrow(/Ed25519/);
    }
    expect(() => updater.setFeedURL(FEED)).not.toThrow();
  });

  test('allows http only for a localhost dev feed', () => {
    const { updater } = makeUpdater({});
    updater.setFeedURL('http://localhost:8080/feed');
    expect(updater.getFeedURL()).toBe('http://localhost:8080/feed');
  });

  test('getFeedURL is empty before configuration', () => {
    expect(makeUpdater({}).updater.getFeedURL()).toBe('');
  });

  test('each call replaces every option, so an omitted channel no longer applies', async () => {
    const h = makeUpdater({}, '2.0.0'); // the feed's manifest is on "stable"
    h.updater.setFeedURL({ ...FEED, channel: 'canary' });
    h.updater.setFeedURL(FEED);
    expect((await h.updater.checkForUpdates())?.updateInfo.version).toBe('2.0.0');
  });

  test("switching feeds drops the previous feed's pending update; re-setting the same keeps it", async () => {
    const h = makeUpdater({}, '2.0.0');
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    h.updater.setFeedURL({ ...FEED });
    expect(await h.updater.downloadUpdate()).toBeDefined();
    h.updater.setFeedURL({ ...FEED, url: 'https://feed/beta' });
    expect(await settled(h.updater.downloadUpdate())).toThrow(/no update available/);
  });
});

describe('autoUpdater.checkForUpdates', () => {
  test('rejects and emits error when the feed URL is not set', async () => {
    const h = makeUpdater({});
    expect(await settled(h.updater.checkForUpdates())).toThrow(/feed URL is not set/);
    expect(await settled(h.updater.downloadUpdate())).toThrow(/feed URL is not set/);
    expect(h.events.filter((e) => e === 'error')).toHaveLength(2);
  });

  test('emits update-available and returns the result for a newer version', async () => {
    const h = makeUpdater({}, '2.0.0');
    h.updater.autoDownload = false;
    h.updater.setFeedURL('https://feed');
    const result = await h.updater.checkForUpdates();
    expect(result?.updateInfo).toEqual({ version: '2.0.0', releaseName: 'My App' });
    expect(h.events).toEqual(['checking-for-update', 'update-available']);
  });

  test('refuses to check while the running version is unknown (0.0.0), which would reinstall forever', async () => {
    const h = makeUpdater({ currentVersion: () => '0.0.0' }, '2.0.0');
    h.updater.setFeedURL(FEED);
    expect(await settled(h.updater.checkForUpdates())).toThrow(/version/);
    expect(h.events).not.toContain('update-available');
    expect(h.events).toContain('error');
  });

  test('emits update-not-available and returns null for an equal/older version', async () => {
    const h = makeUpdater({}, '1.0.0');
    h.updater.setFeedURL('https://feed');
    expect(await h.updater.checkForUpdates()).toBeNull();
    expect(h.events).toEqual(['checking-for-update', 'update-not-available']);
  });

  test('emits error and rejects on a network failure', async () => {
    const h = makeUpdater({
      fetchText: async () => {
        throw new Error('offline');
      },
    });
    h.updater.setFeedURL('https://feed');
    expect(await settled(h.updater.checkForUpdates())).toThrow('offline');
    expect(h.events).toEqual(['checking-for-update', 'error']);
  });

  test('rejects a malformed (non-JSON) manifest', async () => {
    const h = makeUpdater({ fetchText: async () => '<html>nope</html>' });
    h.updater.setFeedURL('https://feed');
    expect(await settled(h.updater.checkForUpdates())).toThrow(/not valid JSON/);
  });

  test('rejects an update built for another os/arch', async () => {
    const h = makeUpdater({ currentOs: () => 'linux' }, '2.0.0'); // manifest targets macos
    h.updater.setFeedURL('https://feed');
    expect(await settled(h.updater.checkForUpdates())).toThrow(/macos.*linux|linux.*build/i);
    expect(h.events).toContain('error');
  });

  test('rejects an update on a different channel than configured', async () => {
    const h = makeUpdater({}, '2.0.0'); // manifest channel is "stable"
    h.updater.setFeedURL({ url: 'https://feed', publicKey: KEYS.publicKey, channel: 'canary' });
    expect(await settled(h.updater.checkForUpdates())).toThrow(/channel/i);
    expect(h.events).toContain('error');
  });

  test('with a key, refuses a re-labelled update.json before announcing it (rollback guard)', async () => {
    const h = makeUpdater(
      // A genuinely signed 2.0.0 release re-served under a forged version.
      { fetchText: signedFeed(manifest('99.0.0'), manifest('2.0.0')) },
      '99.0.0',
    );
    h.updater.setFeedURL(FEED);
    expect(await settled(h.updater.checkForUpdates())).toThrow(/update\.json signature/);
    expect(h.events).toEqual(['checking-for-update', 'error']);
  });

  test('a packaged app refuses an update built under another name (one key, two apps)', async () => {
    const h = makeUpdater({ builtFor: () => ({ name: 'Other App', channel: 'stable' }) });
    h.updater.setFeedURL(FEED);
    expect(await settled(h.updater.checkForUpdates())).toThrow(
      /"My App", not this app's "Other App"/,
    );
    expect(h.events).not.toContain('update-available');
  });

  test('a packaged app holds a feed to the channel it was built for unless told otherwise', async () => {
    const h = makeUpdater({ builtFor: () => ({ name: 'My App', channel: 'canary' }) });
    h.updater.setFeedURL(FEED); // the feed's manifest is on "stable"
    expect(await settled(h.updater.checkForUpdates())).toThrow(
      /channel "stable", not the configured "canary"/,
    );
    h.updater.setFeedURL({ ...FEED, channel: 'stable' });
    expect(await h.updater.checkForUpdates()).not.toBeNull();
  });

  test('accepts a matching configured channel', async () => {
    const h = makeUpdater({}, '2.0.0');
    h.updater.setFeedURL({ url: 'https://feed', publicKey: KEYS.publicKey, channel: 'stable' });
    const result = await h.updater.checkForUpdates();
    expect(result?.updateInfo.version).toBe('2.0.0');
  });
});

describe('autoUpdater feed URLs', () => {
  test('keep an access token in the query on every request', async () => {
    const urls: string[] = [];
    const feed = signedFeed(manifest('2.0.0'));
    const h = makeUpdater({
      fetchText: async (url) => {
        urls.push(url);
        return feed(new URL(url).pathname);
      },
      fetchBytes: async (url) => {
        urls.push(url);
        return ARTIFACT;
      },
    });
    h.updater.setFeedURL({ ...FEED, url: 'https://feed/app?token=abc' });
    await h.updater.checkForUpdates();
    await h.updater.downloadUpdate();
    expect(urls.map((url) => new URL(url).pathname).sort()).toEqual([
      '/app/my-app-stable-macos-arm64.tar.zst',
      '/app/my-app-stable-macos-arm64.tar.zst.sig',
      '/app/update.json',
      '/app/update.json.sig',
    ]);
    expect(urls.every((url) => url.endsWith('?token=abc'))).toBe(true);
  });
});

describe('autoUpdater.downloadUpdate', () => {
  test('rejects when no update has been checked', async () => {
    const h = makeUpdater({});
    h.updater.setFeedURL('https://feed');
    expect(await settled(h.updater.downloadUpdate())).toThrow(/no update available/);
  });

  test('refuses to download when no public key is configured (unsigned updates)', async () => {
    const h = makeUpdater({}, '2.0.0');
    h.updater.setFeedURL('https://feed');
    await h.updater.checkForUpdates();
    expect(await settled(h.updater.downloadUpdate())).toThrow(/public key/i);
    expect(h.events).toContain('error');
  });

  test('verifies signature + hash, decompresses, stages, and emits update-downloaded', async () => {
    const h = makeUpdater({}, '2.0.0');
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    const staged = await h.updater.downloadUpdate();
    expect(staged.manifest.version).toBe('2.0.0');
    expect(staged.tarPath).toContain(ARTIFACT_HASH);
    expect(h.decompressed[0]).toEqual(ARTIFACT);
    expect(h.events).toContain('update-downloaded');
  });

  test('rejects an artifact whose signature does not verify against the public key', async () => {
    const feed = signedFeed(manifest('2.0.0'));
    const otherSig = signArtifact(generateSigningKeyPair().privateKey, ARTIFACT);
    const h = makeUpdater({
      fetchText: async (url) => (url.endsWith('.tar.zst.sig') ? otherSig : feed(url)),
    });
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    expect(await settled(h.updater.downloadUpdate())).toThrow(/artifact signature/i);
    expect(h.events).toContain('error');
  });

  test('refuses to download an update this install could not take', async () => {
    let fetched = false;
    const h = makeUpdater({
      assertInstallable: () => {
        throw new Error('autoUpdater: cannot replace /Volumes/My App/My App.app (EROFS)');
      },
      fetchBytes: async () => {
        fetched = true;
        return ARTIFACT;
      },
    });
    h.updater.autoDownload = false;
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    expect(await settled(h.updater.downloadUpdate())).toThrow(/EROFS/);
    expect(fetched).toBe(false);
  });

  test('rejects + emits error on an artifact size mismatch', async () => {
    const h = makeUpdater({ fetchBytes: async () => new Uint8Array([1, 2]) }, '2.0.0');
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    expect(await settled(h.updater.downloadUpdate())).toThrow(/size mismatch/);
    expect(h.events).toContain('error');
  });

  test('rejects on an artifact hash mismatch', async () => {
    const wrong = new Uint8Array([9, 9, 9, 9, 9, 9, 9, 9]); // same length, different bytes
    const h = makeUpdater({ fetchBytes: async () => wrong }, '2.0.0');
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    expect(await settled(h.updater.downloadUpdate())).toThrow(/hash mismatch/);
  });

  test('refuses an artifact whose declared size exceeds the compressed cap', async () => {
    let fetched = false;
    const h = makeUpdater(
      {
        fetchText: signedFeed({ ...manifest('2.0.0'), size: MAX_COMPRESSED_ARTIFACT_BYTES + 1 }),
        fetchBytes: async () => {
          fetched = true;
          return ARTIFACT;
        },
      },
      '2.0.0',
    );
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    expect(await settled(h.updater.downloadUpdate())).toThrow(/exceeds|limit/i);
    expect(fetched).toBe(false); // rejected before spending the download
  });
});

describe('autoUpdater downloads like Electron', () => {
  const downloaded = (h: Harness) =>
    new Promise<unknown[]>((resolve) =>
      h.updater.once('update-downloaded', (...args) => resolve(args)),
    );

  test("downloads on its own after update-available and passes Electron's arguments", async () => {
    const h = makeUpdater({});
    h.updater.setFeedURL(FEED);
    const args = downloaded(h);
    await h.updater.checkForUpdates();
    const [event, releaseNotes, releaseName, releaseDate, updateURL] = await args;
    expect(event).toEqual({ version: '2.0.0', releaseName: 'My App' });
    expect([releaseNotes, releaseName, updateURL]).toEqual([
      '',
      'My App',
      'https://feed/my-app-stable-macos-arm64.tar.zst',
    ]);
    expect(releaseDate).toBeInstanceOf(Date);
  });

  test('with autoDownload off, nothing downloads until downloadUpdate()', async () => {
    let fetches = 0;
    const h = makeUpdater({
      fetchBytes: async () => {
        fetches += 1;
        return ARTIFACT;
      },
    });
    h.updater.autoDownload = false;
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    await Bun.sleep(5);
    expect(fetches).toBe(0);
    await h.updater.downloadUpdate();
    expect(fetches).toBe(1);
  });

  test('shares a download in flight and never repeats a staged one', async () => {
    let fetches = 0;
    const h = makeUpdater({
      fetchBytes: async () => {
        fetches += 1;
        return ARTIFACT;
      },
    });
    h.updater.autoDownload = false;
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    const [a, b] = await Promise.all([h.updater.downloadUpdate(), h.updater.downloadUpdate()]);
    expect(a).toBe(b);
    await h.updater.checkForUpdates();
    expect(await h.updater.downloadUpdate()).toBe(a);
    expect(fetches).toBe(1);
    expect(h.events.filter((e) => e === 'update-downloaded')).toHaveLength(2);
  });
});

describe('autoUpdater fire-and-forget calls (Electron style)', () => {
  test('a failure reaches the error listener without an unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      const h = makeUpdater({
        fetchText: async () => {
          throw new Error('offline');
        },
      });
      h.updater.setFeedURL(FEED);
      h.updater.checkForUpdates();
      h.updater.downloadUpdate();
      await Bun.sleep(10);
      expect(h.events.filter((e) => e === 'error')).toHaveLength(2);
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});

describe('autoUpdater.quitAndInstall', () => {
  test('throws when nothing is staged', () => {
    const { updater } = makeUpdater({});
    expect(() => updater.quitAndInstall()).toThrow(/no update downloaded/);
  });

  test('delegates the staged update to the installer', async () => {
    const h = makeUpdater({}, '2.0.0');
    h.updater.setFeedURL(FEED);
    await h.updater.checkForUpdates();
    await h.updater.downloadUpdate();
    h.updater.quitAndInstall();
    expect(h.staged).toHaveLength(1);
    expect(h.staged[0]?.manifest.version).toBe('2.0.0');
  });
});

describe('stageUpdate', () => {
  test('keeps one private stage dir per app, each download replacing the last', async () => {
    const root = mkdtempSync(join(tmpdir(), 'bunmaska-stage-'));
    try {
      const dir = stageDirFor('/Applications/A.app/Contents/MacOS/A', root);
      expect(stageDirFor('/Applications/A.app/Contents/MacOS/A', root)).toBe(dir);
      expect(stageDirFor('/Applications/B.app/Contents/MacOS/B', root)).not.toBe(dir);
      const first = await stageUpdate(dir, TAR);
      const second = await stageUpdate(dir, new Uint8Array([7, 7]));
      expect(second).toBe(first);
      expect(readdirSync(dir)).toEqual(['update.tar']);
      expect(new Uint8Array(readFileSync(second))).toEqual(new Uint8Array([7, 7]));
      if (process.platform !== 'win32') {
        expect(statSync(dir).mode & 0o777).toBe(0o700);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test.skipIf(process.platform === 'win32')(
    'refuses a stage dir another user could have planted on a shared /tmp',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'bunmaska-stage-'));
      try {
        const open = join(root, 'open');
        mkdirSync(open, { mode: 0o755 });
        chmodSync(open, 0o755);
        expect(await settled(stageUpdate(open, TAR))).toThrow(/not a private directory/);
        symlinkSync(root, join(root, 'link'));
        expect(await settled(stageUpdate(join(root, 'link'), TAR))).toThrow(
          /not a private directory/,
        );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
});
