// autoUpdater's production plumbing: feed options, capped feed fetches, the per-app stage dir and
// what `bunmaska build` baked into the app. Tests replace the side effects through the constructor.

import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fetchCapped, isSecureFeedUrl } from '../../common/feed-fetch';
import {
  type ArtifactOs,
  type BuiltFor,
  builtForOf,
  type UpdateManifest,
} from '../../common/manifest';
import { type Arch, currentArch, currentPlatform } from '../../common/platform';
import { isEd25519PublicKey } from '../../common/signature';
import { appIdentity } from '../engine/resolve';
import { app } from './app';
import { assertInstallable, defaultInstall } from './update-installer';

export type FeedURLOptions = {
  readonly url: string;
  /**
   * PEM Ed25519 key that `update.json.sig` and `<artifact>.sig` must verify against;
   * required to download. The publisher's own release key, not a Bunmaska key.
   */
  readonly publicKey?: string;
  /**
   * A manifest on another channel is rejected (channel confusion). Defaults to the channel
   * `bunmaska build` baked into a packaged app.
   */
  readonly channel?: string;
};

export type StagedUpdate = {
  readonly manifest: UpdateManifest;
  /** The decompressed `.tar` in the app's private stage dir, where the default installer also writes. */
  readonly tarPath: string;
};

export type AutoUpdaterDeps = {
  readonly fetchText: (url: string) => Promise<string>;
  /** Rejects once the body passes `maxBytes`, without buffering the rest. */
  readonly fetchBytes: (url: string, maxBytes: number) => Promise<Uint8Array>;
  readonly currentVersion: () => string;
  readonly currentOs: () => ArtifactOs;
  readonly currentArch: () => Arch;
  readonly decompress: (bytes: Uint8Array) => Promise<Uint8Array>;
  readonly stage: (tarBytes: Uint8Array, manifest: UpdateManifest) => Promise<string>;
  readonly install: (staged: StagedUpdate) => void;
  /** The bundle name and channel the build baked in; `undefined` in a dev run. */
  readonly builtFor: () => BuiltFor | undefined;
  /** Throws when quitAndInstall could not swap this app in place; checked before downloading. */
  readonly assertInstallable: () => void;
};

/** `setFeedURL`'s argument, checked: https only (http on localhost for dev), an Ed25519 key. */
export const validFeedOptions = (options: FeedURLOptions | string): FeedURLOptions => {
  const opts = typeof options === 'string' ? { url: options } : options;
  if (typeof opts.url !== 'string' || opts.url.length === 0) {
    throw new Error('autoUpdater.setFeedURL: a non-empty url is required');
  }
  let parsed: URL;
  try {
    parsed = new URL(opts.url);
  } catch {
    throw new Error(`autoUpdater.setFeedURL: invalid url ${JSON.stringify(opts.url)}`);
  }
  if (!isSecureFeedUrl(parsed)) {
    throw new Error(
      `autoUpdater.setFeedURL: refusing a non-HTTPS feed url ${JSON.stringify(opts.url)} (https is required; http is allowed only for localhost)`,
    );
  }
  if (opts.publicKey !== undefined && !isEd25519PublicKey(opts.publicKey)) {
    throw new Error(
      'autoUpdater.setFeedURL: publicKey is not a PEM Ed25519 public key (use the update-public-key.pem from bunmaska keygen)',
    );
  }
  return opts;
};

/** update.json and a `.sig` are a few hundred bytes; a body past this is hostile. */
const MAX_FEED_TEXT_BYTES = 64 * 1024;

/** One stage dir per app, so each download replaces the last instead of piling up in TEMP. */
export const stageDirFor = (appKey: string, tmp: string = tmpdir()): string =>
  join(tmp, `bunmaska-update-${createHash('sha256').update(appKey).digest('hex').slice(0, 16)}`);

/**
 * Writes the tar into the app's stage dir in one rename, so a waiting helper extracts a whole tar.
 * The name is fixed, so on a shared /tmp another user could create it first and swap the verified
 * tar: only a real directory this user owns, closed to everyone else, is used.
 */
export const stageUpdate = async (dir: string, tarBytes: Uint8Array): Promise<string> => {
  try {
    mkdirSync(dir, { mode: 0o700 });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw error;
    }
  }
  const info = lstatSync(dir);
  const uid = process.getuid?.();
  if (
    !info.isDirectory() ||
    (uid !== undefined && (info.uid !== uid || (info.mode & 0o077) !== 0))
  ) {
    throw new Error(
      `autoUpdater: ${dir} is not a private directory of this user; not staging there`,
    );
  }
  const tarPath = join(dir, 'update.tar');
  const partial = `${tarPath}.${process.pid}.partial`;
  try {
    await Bun.write(partial, tarBytes);
    renameSync(partial, tarPath);
  } catch (error) {
    rmSync(partial, { force: true });
    throw error;
  }
  return tarPath;
};

/** What `bunmaska build` recorded beside a compiled app's binary; older builds recorded none. */
const readBuiltFor = (): BuiltFor | undefined => {
  if (!app.isPackaged) {
    return undefined;
  }
  try {
    const pkg: unknown = JSON.parse(
      readFileSync(join(dirname(process.execPath), 'package.json'), 'utf8'),
    );
    return builtForOf(pkg);
  } catch {
    return undefined;
  }
};

export const productionDeps = (): AutoUpdaterDeps => ({
  fetchText: async (url) => new TextDecoder().decode(await fetchCapped(url, MAX_FEED_TEXT_BYTES)),
  fetchBytes: fetchCapped,
  currentVersion: () => app.getVersion(),
  currentOs: currentPlatform,
  currentArch,
  // Async zstd runs on Bun's threadpool; a sync decompress would freeze the pumped main thread.
  decompress: async (bytes) => new Uint8Array(await Bun.zstdDecompress(bytes)),
  stage: (tarBytes) => stageUpdate(stageDirFor(appIdentity(process.execPath, Bun.main)), tarBytes),
  install: defaultInstall,
  builtFor: readBuiltFor,
  assertInstallable,
});
