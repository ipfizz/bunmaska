// The engine store: `<root>/<engine-id>/`, side by side, refcounted by `.links/`. An engine
// is installed iff its INSTALLATION_COMPLETE marker exists, so the marker is written last
// and removed first; a half-written or half-deleted engine never looks installed.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { type EngineOs, type EngineRef, isEngineId } from './engine-id';
import { LOCK_FILE } from './engine-lock';
import { BunmaskaError } from './errors';
import type { Arch } from './platform';

export const INSTALLATION_COMPLETE = 'INSTALLATION_COMPLETE';
/** The dir beside the executable that `build --embed-engine` copies an engine into. */
export const BUNDLED_ENGINE_DIRNAME = 'webkit';

export type StoreEnv = Record<string, string | undefined>;

/** `~/.bunmaska`: the engine store's parent, and where keygen keeps private keys. */
export const bunmaskaHome = (env: StoreEnv = process.env): string =>
  env['BUNMASKA_HOME'] ?? join(env['HOME'] ?? env['USERPROFILE'] ?? homedir(), '.bunmaska');

export const enginesPath = (env: StoreEnv = process.env): string =>
  env['BUNMASKA_ENGINES_PATH'] ?? join(bunmaskaHome(env), 'webkit');

/**
 * Reject an id that is not one contained dir segment under `root`, or that no app could pin.
 * Ids arrive untrusted (feed manifest, engine.json) and name dirs install `rm`s and renames
 * over: `../../x` or an absolute path would be traversal plus arbitrary delete.
 */
export const assertSafeEngineId = (root: string, id: string): void => {
  const base = resolve(root);
  const dir = resolve(base, id);
  const unsafe =
    id.length === 0 ||
    id.includes('/') ||
    id.includes('\\') ||
    id.includes('\0') ||
    id.startsWith('.') || // .links, .tmp-*: store internals
    id === LOCK_FILE ||
    id === INSTALLATION_COMPLETE ||
    isAbsolute(id) ||
    !dir.startsWith(base + sep);
  if (unsafe) {
    throw new BunmaskaError(`engine store: refusing unsafe engine id ${JSON.stringify(id)}`, {
      code: 'ERR_ENGINE_ID',
    });
  }
  if (!isEngineId(id)) {
    throw new BunmaskaError(
      `engine store: ${JSON.stringify(id)} is not a valid engine-id, so no app could pin it`,
      { code: 'ERR_ENGINE_ID' },
    );
  }
};

export const engineDir = (root: string, id: string): string => join(root, id);

export const markerPath = (root: string, id: string): string =>
  join(root, id, INSTALLATION_COMPLETE);

export const isInstalled = (root: string, id: string): boolean => existsSync(markerPath(root, id));

/**
 * Why a Blink pin for this OS cannot run here, else `undefined`. Blink never falls back to WebKit
 * (an app pins it for Chromium-only APIs, D048); a pin for another OS warns like any other.
 */
export const blinkPinProblem = (
  id: string,
  ref: EngineRef,
  host: { readonly os: EngineOs; readonly arch: Arch },
  installed: boolean,
): string | undefined => {
  if (ref.engine !== 'cef' || ref.os !== host.os) {
    return undefined;
  }
  if (ref.arch !== host.arch) {
    return `the Blink engine ${id} is built for ${ref.os}-${ref.arch}, not this ${host.os}-${host.arch} machine, and Blink never falls back to WebKit`;
  }
  return installed
    ? undefined
    : `the Blink engine ${id} is not installed, and Blink never falls back to WebKit; build it with tools/engine/build-cef-engine.ts from a bunmaska checkout, then run bunmaska engine install <its dir>`;
};

/** The installed (marker-complete) engine ids in the store, sorted. */
export const listInstalled = (root: string): string[] => {
  if (!existsSync(root)) {
    return [];
  }
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .filter((name) => isInstalled(root, name))
    .sort();
};

/** The `engine.json` manifest shipped inside every engine dir. */
export type EngineManifest = {
  readonly id: string;
  readonly soname: string;
  readonly hash?: string;
  readonly size?: number;
};

/** Read + validate an engine's `engine.json` from a dir. Throws if missing/invalid. */
export const readEngineManifest = (dir: string): EngineManifest => {
  let raw: unknown;
  try {
    // PowerShell 5.1 writes a UTF-8 BOM.
    raw = JSON.parse(readFileSync(join(dir, 'engine.json'), 'utf8').replace(/^﻿/, ''));
  } catch {
    throw new BunmaskaError(`engine: no readable engine.json in ${dir}`, {
      code: 'ERR_ENGINE_MANIFEST',
    });
  }
  const record = (raw ?? {}) as Record<string, unknown>;
  if (typeof record['id'] !== 'string' || typeof record['soname'] !== 'string') {
    throw new BunmaskaError(`engine: engine.json in ${dir} must have string "id" and "soname"`, {
      code: 'ERR_ENGINE_MANIFEST',
    });
  }
  return {
    id: record['id'],
    soname: record['soname'],
    ...(typeof record['hash'] === 'string' ? { hash: record['hash'] } : {}),
    ...(typeof record['size'] === 'number' ? { size: record['size'] } : {}),
  };
};

export type VerifyResult = {
  readonly id: string;
  readonly ok: boolean;
  readonly problems: string[];
};

/** Structural check only: the marker, the engine.json id, and its soname in `lib/`. */
export const verifyEngine = (root: string, id: string): VerifyResult => {
  const problems: string[] = [];
  const dir = engineDir(root, id);
  if (!existsSync(dir)) {
    return { id, ok: false, problems: [`not installed (no directory ${dir})`] };
  }
  if (!isInstalled(root, id)) {
    problems.push('missing INSTALLATION_COMPLETE marker (incomplete install)');
  }
  try {
    const manifest = readEngineManifest(dir);
    if (manifest.id !== id) {
      problems.push(`engine.json id ${manifest.id} does not match dir ${id}`);
    }
    if (!existsSync(join(dir, 'lib', manifest.soname))) {
      problems.push(`missing lib/${manifest.soname}`);
    }
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  return { id, ok: problems.length === 0, problems };
};
