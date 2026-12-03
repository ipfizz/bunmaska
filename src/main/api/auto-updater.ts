import { EventEmitter } from 'node:events';
import {
  contentHash,
  isNewerVersion,
  parseUpdateManifest,
  type UpdateManifest,
} from '../../common/manifest';
import { assertSizeWithin, feedFileUrl, withPathSuffix } from '../../common/feed-fetch';
import { markHandled } from '../../common/report-error';
import { verifyArtifact } from '../../common/signature';
import { DEFAULT_APP_VERSION } from './app-metadata';
import {
  type AutoUpdaterDeps,
  type FeedURLOptions,
  productionDeps,
  type StagedUpdate,
  validFeedOptions,
} from './update-feed';

/** Sanity bounds on publisher-signed input; the download itself is capped at the signed size. */
export const MAX_COMPRESSED_ARTIFACT_BYTES = 512 * 1024 * 1024;
export const MAX_DECOMPRESSED_TAR_BYTES = 2 * 1024 * 1024 * 1024;

/** Carried by the `update-*` events. */
export type UpdateInfo = {
  readonly version: string;
  readonly releaseName: string;
};

export type UpdateCheckResult = {
  readonly updateInfo: UpdateInfo;
  readonly manifest: UpdateManifest;
};

const toUpdateInfo = (manifest: UpdateManifest): UpdateInfo => ({
  version: manifest.version,
  releaseName: manifest.name,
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
    // A custom installer decides for itself where it can write.
    const custom = deps?.install === undefined ? {} : { assertInstallable: () => undefined };
    this.#deps = { ...productionDeps(), ...custom, ...deps };
  }

  /** Base URL of the channel feed; https only, except http on localhost for dev. */
  setFeedURL(options: FeedURLOptions | string): void {
    const opts = validFeedOptions(options);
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

  /** update.json, signature-checked when a key is set, held to this build's os, arch, channel, name. */
  async #fetchManifest(feedURL: string): Promise<UpdateManifest> {
    if (this.#deps.currentVersion() === DEFAULT_APP_VERSION) {
      throw new Error(
        `autoUpdater: the running app's version is unknown (${DEFAULT_APP_VERSION}), so every update would reinstall forever; set "version" in package.json`,
      );
    }
    const url = feedFileUrl(feedURL, 'update.json');
    const text = await this.#deps.fetchText(url);
    const manifest = parseUpdateManifest(text);
    if (this.#publicKey !== undefined) {
      // Nothing below may act on a version, name or channel the publisher did not sign.
      await this.#verifySignature(
        this.#publicKey,
        url,
        new TextEncoder().encode(text),
        'update.json',
      );
    }
    const os = this.#deps.currentOs();
    const arch = this.#deps.currentArch();
    if (manifest.os !== os || manifest.arch !== arch) {
      throw new Error(
        `autoUpdater: update targets ${manifest.os}/${manifest.arch}, not this ${os}/${arch} build`,
      );
    }
    // One key may sign several apps and channels: a feed must serve the build this app came from.
    const builtFor = this.#deps.builtFor();
    const channel = this.#channel ?? builtFor?.channel;
    if (channel !== undefined && manifest.channel !== channel) {
      throw new Error(
        `autoUpdater: update is on channel "${manifest.channel}", not the configured "${channel}"`,
      );
    }
    if (builtFor !== undefined && manifest.name !== builtFor.name) {
      throw new Error(
        `autoUpdater: update is for "${manifest.name}", not this app's "${builtFor.name}"`,
      );
    }
    return manifest;
  }

  async #check(): Promise<UpdateCheckResult | null> {
    const feedURL = this.#requireFeedURL();
    this.emit('checking-for-update');
    let manifest: UpdateManifest;
    try {
      manifest = await this.#fetchManifest(feedURL);
    } catch (cause) {
      throw this.#emitError(cause);
    }
    const updateInfo = toUpdateInfo(manifest);
    if (!isNewerVersion(manifest.version, this.#deps.currentVersion())) {
      this.#available = undefined;
      this.emit('update-not-available', updateInfo);
      return null;
    }
    this.#available = manifest;
    this.emit('update-available', updateInfo);
    if (this.autoDownload) {
      void this.downloadUpdate();
    }
    return { updateInfo, manifest };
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
      this.#deps.assertInstallable();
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
