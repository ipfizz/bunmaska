import { EventEmitter } from 'node:events';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  type ArtifactOs,
  type BuiltFor,
  builtForOf,
  contentHash,
  isNewerVersion,
  parseUpdateManifest,
  type UpdateManifest,
} from '../../common/manifest';
import {
  assertSizeWithin,
  feedFileUrl,
  fetchCapped,
  isSecureFeedUrl,
  withPathSuffix,
} from '../../common/feed-fetch';
import { type Arch, currentArch as hostArch, currentPlatform } from '../../common/platform';
import { markHandled } from '../../common/report-error';
import { isEd25519PublicKey, verifyArtifact } from '../../common/signature';
import { app } from './app';
import { DEFAULT_APP_VERSION } from './app-metadata';
import { defaultInstall } from './update-installer';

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

/** Sanity bounds on publisher-signed input; the download itself is capped at the signed size. */
export const MAX_COMPRESSED_ARTIFACT_BYTES = 512 * 1024 * 1024;
export const MAX_DECOMPRESSED_TAR_BYTES = 2 * 1024 * 1024 * 1024;

/** Carried by the `update-*` events. */
export type UpdateInfo = {
  readonly version: string;
  readonly releaseName: string;
};

export type StagedUpdate = {
  readonly manifest: UpdateManifest;
  /** The decompressed `.tar`, alone in a private dir the default installer also writes into. */
  readonly tarPath: string;
};

export type UpdateCheckResult = {
  readonly updateInfo: UpdateInfo;
  readonly manifest: UpdateManifest;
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
};

const toUpdateInfo = (manifest: UpdateManifest): UpdateInfo => ({
  version: manifest.version,
  releaseName: manifest.name,
});

/** update.json and a `.sig` are a few hundred bytes; a body past this is hostile. */
const MAX_FEED_TEXT_BYTES = 64 * 1024;

const httpFetchText = async (url: string): Promise<string> =>
  new TextDecoder().decode(await fetchCapped(url, MAX_FEED_TEXT_BYTES));

/** A fresh 0700 dir: a guessable name in a shared /tmp lets another user swap the verified tar. */
export const stageToTmp = async (tarBytes: Uint8Array): Promise<string> => {
  const tarPath = join(mkdtempSync(join(tmpdir(), 'bunmaska-update-')), 'update.tar');
  await Bun.write(tarPath, tarBytes);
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

const productionDeps = (): AutoUpdaterDeps => ({
  fetchText: httpFetchText,
  fetchBytes: fetchCapped,
  currentVersion: () => app.getVersion(),
  currentOs: currentPlatform,
  currentArch: hostArch,
  // Async zstd runs on Bun's threadpool; a sync decompress would freeze the pumped main thread.
  decompress: async (bytes) => new Uint8Array(await Bun.zstdDecompress(bytes)),
  stage: stageToTmp,
  install: defaultInstall,
  builtFor: readBuiltFor,
});

export class AutoUpdaterImpl extends EventEmitter {
  readonly #deps: AutoUpdaterDeps;
  #feedURL: string | undefined;
  #publicKey: string | undefined;
  #channel: string | undefined;
  /** Signature-checked when a key is set; any setFeedURL change clears it. */
  #available: UpdateManifest | undefined;
  #downloading: Promise<StagedUpdate> | undefined;
  #staged: StagedUpdate | undefined;
  /** Download as soon as an update is available, as Electron does (electron-updater's flag). */
  autoDownload = true;

  constructor(deps?: Partial<AutoUpdaterDeps>) {
    super();
    this.#deps = { ...productionDeps(), ...deps };
  }

  /** Base URL of the channel feed; https only, except http on localhost for dev. */
  setFeedURL(options: FeedURLOptions | string): void {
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
    // Each call replaces the whole feed; an update found or staged under another one is dropped.
    if (
      opts.url !== this.#feedURL ||
      opts.publicKey !== this.#publicKey ||
      opts.channel !== this.#channel
    ) {
      this.#available = undefined;
      this.#staged = undefined;
    }
    this.#feedURL = opts.url;
    this.#publicKey = opts.publicKey;
    this.#channel = opts.channel;
  }

  /** `''` if none is set. */
  getFeedURL(): string {
    return this.#feedURL ?? '';
  }

  #requireFeedURL(): string {
    if (this.#feedURL === undefined) {
      throw this.#emitError(new Error('autoUpdater: feed URL is not set; call setFeedURL first'));
    }
    return this.#feedURL;
  }

  #requirePublicKey(): string {
    if (this.#publicKey === undefined || this.#publicKey.length === 0) {
      throw new Error(
        'autoUpdater: no update public key configured; pass { publicKey } to setFeedURL (unsigned updates are refused)',
      );
    }
    return this.#publicKey;
  }

  /** Emits `error` only when a listener is attached, so an un-listened emit cannot throw. */
  #emitError(cause: unknown): Error {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    if (this.listenerCount('error') > 0) {
      this.emit('error', error);
    }
    return error;
  }

  /** Throws unless `<url>.sig` is a valid publisher signature over `message`. */
  async #verifySignature(
    publicKey: string,
    url: string,
    message: Uint8Array,
    what: string,
  ): Promise<void> {
    const signature = (await this.#deps.fetchText(withPathSuffix(url, '.sig'))).trim();
    if (!verifyArtifact(publicKey, message, signature)) {
      throw new Error(`autoUpdater: ${what} signature verification failed`);
    }
  }

  /** Returns `null` when no newer version is offered. Rejects on network/manifest failure. */
  checkForUpdates(): Promise<UpdateCheckResult | null> {
    return markHandled(this.#check());
  }

  async #check(): Promise<UpdateCheckResult | null> {
    const feedURL = this.#requireFeedURL();
    this.emit('checking-for-update');
    const currentVersion = this.#deps.currentVersion();
    if (currentVersion === DEFAULT_APP_VERSION) {
      throw this.#emitError(
        new Error(
          `autoUpdater: the running app's version is unknown (${DEFAULT_APP_VERSION}), so every update would reinstall forever; set "version" in package.json`,
        ),
      );
    }
    let manifest: UpdateManifest;
    try {
      const url = feedFileUrl(feedURL, 'update.json');
      const text = await this.#deps.fetchText(url);
      manifest = parseUpdateManifest(text);
      if (this.#publicKey !== undefined) {
        // Nothing below may act on a version, name or channel the publisher did not sign.
        await this.#verifySignature(
          this.#publicKey,
          url,
          new TextEncoder().encode(text),
          'update.json',
        );
      }
    } catch (cause) {
      throw this.#emitError(cause);
    }
    const os = this.#deps.currentOs();
    const arch = this.#deps.currentArch();
    if (manifest.os !== os || manifest.arch !== arch) {
      throw this.#emitError(
        new Error(
          `autoUpdater: update targets ${manifest.os}/${manifest.arch}, not this ${os}/${arch} build`,
        ),
      );
    }
    // One key may sign several apps and channels: a feed must serve the build this app came from.
    const builtFor = this.#deps.builtFor();
    const channel = this.#channel ?? builtFor?.channel;
    if (channel !== undefined && manifest.channel !== channel) {
      throw this.#emitError(
        new Error(
          `autoUpdater: update is on channel "${manifest.channel}", not the configured "${channel}"`,
        ),
      );
    }
    if (builtFor !== undefined && manifest.name !== builtFor.name) {
      throw this.#emitError(
        new Error(
          `autoUpdater: update is for "${manifest.name}", not this app's "${builtFor.name}"`,
        ),
      );
    }
    if (!isNewerVersion(manifest.version, currentVersion)) {
      this.#available = undefined;
      this.emit('update-not-available', toUpdateInfo(manifest));
      return null;
    }
    this.#available = manifest;
    this.emit('update-available', toUpdateInfo(manifest));
    if (this.autoDownload) {
      void this.downloadUpdate();
    }
    return { updateInfo: toUpdateInfo(manifest), manifest };
  }

  /**
   * Download, verify and stage the update from the last {@link checkForUpdates}; a call while
   * one runs shares it. Trust comes only from the two signatures, never the wyhash.
   */
  downloadUpdate(): Promise<StagedUpdate> {
    // Started on a microtask, so a listener calling this again joins instead of recursing.
    this.#downloading ??= markHandled(
      Promise.resolve()
        .then(() => this.#download())
        .finally(() => {
          this.#downloading = undefined;
        }),
    );
    return this.#downloading;
  }

  /** Electron's `(event, releaseNotes, releaseName, releaseDate, updateURL)`; the event is the UpdateInfo. */
  #emitDownloaded(staged: StagedUpdate, feedURL: string): StagedUpdate {
    const { manifest } = staged;
    const url = feedFileUrl(feedURL, manifest.artifact);
    this.emit('update-downloaded', toUpdateInfo(manifest), '', manifest.name, new Date(), url);
    return staged;
  }

  async #download(): Promise<StagedUpdate> {
    const feedURL = this.#requireFeedURL();
    const manifest = this.#available;
    if (manifest === undefined) {
      throw this.#emitError(
        new Error('autoUpdater.downloadUpdate: no update available; call checkForUpdates first'),
      );
    }
    const staged = this.#staged;
    if (staged?.manifest.hash === manifest.hash && staged.manifest.version === manifest.version) {
      return this.#emitDownloaded(staged, feedURL);
    }
    try {
      // checkForUpdates verified update.json under this same key: a key change clears #available.
      const publicKey = this.#requirePublicKey();
      assertSizeWithin(manifest.size, MAX_COMPRESSED_ARTIFACT_BYTES, 'compressed artifact');
      const bytes = await this.#deps.fetchBytes(
        feedFileUrl(feedURL, manifest.artifact),
        manifest.size,
      );
      if (bytes.length !== manifest.size) {
        throw new Error(
          `autoUpdater: artifact size mismatch (expected ${manifest.size}, got ${bytes.length})`,
        );
      }
      const actualHash = contentHash(bytes);
      if (actualHash !== manifest.hash) {
        throw new Error(
          `autoUpdater: artifact hash mismatch (expected ${manifest.hash}, got ${actualHash})`,
        );
      }
      await this.#verifySignature(
        publicKey,
        feedFileUrl(feedURL, manifest.artifact),
        bytes,
        'artifact',
      );
      const tarBytes = await this.#deps.decompress(bytes);
      assertSizeWithin(tarBytes.length, MAX_DECOMPRESSED_TAR_BYTES, 'decompressed update');
      this.#staged = { manifest, tarPath: await this.#deps.stage(tarBytes, manifest) };
      return this.#emitDownloaded(this.#staged, feedURL);
    } catch (cause) {
      throw this.#emitError(cause);
    }
  }

  /** Throws if nothing is downloaded, or if the installer refuses this app's layout. */
  quitAndInstall(): void {
    if (this.#staged === undefined) {
      throw new Error(
        'autoUpdater.quitAndInstall: no update downloaded; call downloadUpdate first',
      );
    }
    this.#deps.install(this.#staged);
  }
}

/** Electron's `autoUpdater` singleton. */
export const autoUpdater = new AutoUpdaterImpl();
export type AutoUpdater = AutoUpdaterImpl;
