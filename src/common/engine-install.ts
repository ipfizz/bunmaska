// Installs into the engine store (engine-store.ts): extract or copy into a private staging dir,
// then rename it in under the store lock and write the marker last.

import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { errorCode, withLock } from './engine-lock';
import {
  assertSafeEngineId,
  engineDir,
  isInstalled,
  markerPath,
  readEngineManifest,
} from './engine-store';
import { BunmaskaError } from './errors';
import { contentHash } from './manifest';

export type InstallSource = {
  readonly id: string;
  readonly bytes: Uint8Array;
  readonly expectedHash: string;
};

export type InstallDeps = {
  /** Populate `destDir` with the engine tree (`lib/`, `engine.json`) from the bytes. */
  readonly extract: (bytes: Uint8Array, destDir: string) => Promise<void>;
  /** Fired immediately after the marker is written. */
  readonly onMarker?: () => void;
};

export type InstallResult = { readonly id: string; readonly installed: boolean };

/** Errors a Windows rename hits while an antivirus scan still holds the freshly written DLLs. */
const SCAN_HELD = new Set(['EPERM', 'EACCES', 'EBUSY']);

export type RenameRetry = {
  readonly platform?: NodeJS.Platform;
  readonly rename?: (from: string, to: string) => void;
  readonly delayMs?: number;
};

/** `renameSync`, retried for about 4.5 s on Windows while a scan holds the tree. */
export const renameWithRetry = async (
  from: string,
  to: string,
  opts: RenameRetry = {},
): Promise<void> => {
  const rename = opts.rename ?? renameSync;
  const delayMs = opts.delayMs ?? 100;
  for (let attempt = 1; ; attempt += 1) {
    try {
      rename(from, to);
      return;
    } catch (error) {
      const retry =
        (opts.platform ?? process.platform) === 'win32' &&
        attempt < 10 &&
        SCAN_HELD.has(errorCode(error) ?? '');
      if (!retry) {
        throw error;
      }
      await Bun.sleep(attempt * delayMs);
    }
  }
};

/** Swap populated staging into place under the store lock; the slow extract/copy ran outside it. */
const swapIn = async (
  root: string,
  id: string,
  staging: string,
  soname: string,
  onMarker?: () => void,
): Promise<InstallResult> => {
  if (!existsSync(join(staging, 'lib', soname))) {
    throw new BunmaskaError(`engine ${id}: no lib/${soname} (its engine.json soname)`, {
      code: 'ERR_ENGINE_MANIFEST',
    });
  }
  return withLock(root, async () => {
    if (isInstalled(root, id)) {
      rmSync(staging, { recursive: true, force: true });
      return { id, installed: false };
    }
    const dest = engineDir(root, id);
    rmSync(dest, { recursive: true, force: true }); // clear a partial prior install
    await renameWithRetry(staging, dest);
    writeFileSync(markerPath(root, id), `${new Date().toISOString()}\n`);
    onMarker?.();
    return { id, installed: true };
  });
};

/** Idempotent; a hash mismatch throws and leaves no engine dir behind. */
export const installFromSource = async (
  root: string,
  source: InstallSource,
  deps: InstallDeps,
): Promise<InstallResult> => {
  assertSafeEngineId(root, source.id);
  if (isInstalled(root, source.id)) {
    return { id: source.id, installed: false };
  }
  const actual = contentHash(source.bytes);
  if (actual !== source.expectedHash) {
    throw new BunmaskaError(
      `engine ${source.id}: integrity check failed: hash ${actual} != expected ${source.expectedHash}`,
      { code: 'ERR_ENGINE_INTEGRITY' },
    );
  }
  mkdirSync(root, { recursive: true });
  const staging = mkdtempSync(join(root, '.tmp-'));
  try {
    await deps.extract(source.bytes, staging);
    // Bind the store dir to the SIGNED engine.json inside the artifact: the .sig
    // covers the bytes, not the claimed id, so without this a genuinely-signed
    // older/other engine could install under a different pinned id (downgrade).
    const extracted = readEngineManifest(staging);
    if (extracted.id !== source.id) {
      throw new BunmaskaError(
        `engine ${source.id}: signed engine.json declares a different id ${JSON.stringify(extracted.id)}`,
        { code: 'ERR_ENGINE_INTEGRITY' },
      );
    }
    return await swapIn(root, source.id, staging, extracted.soname, deps.onMarker);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
};

/** Install a local, already-extracted engine tree; unsigned, unlike feed installs. Idempotent. */
export const installFromDir = async (
  root: string,
  sourceDir: string,
  deps: { readonly copyTree?: (from: string, to: string) => void } = {},
): Promise<InstallResult> => {
  const manifest = readEngineManifest(sourceDir);
  assertSafeEngineId(root, manifest.id);
  if (isInstalled(root, manifest.id)) {
    return { id: manifest.id, installed: false };
  }
  const copyTree = deps.copyTree ?? ((from, to) => cpSync(from, to, { recursive: true }));
  mkdirSync(root, { recursive: true });
  const staging = mkdtempSync(join(root, '.tmp-'));
  try {
    copyTree(sourceDir, staging);
    return await swapIn(root, manifest.id, staging, manifest.soname);
  } catch (error) {
    rmSync(staging, { recursive: true, force: true });
    throw error;
  }
};
