// The store's refcount (engine-store.ts): one link file per app that needs an engine, and the
// gc that frees every engine no live app links.

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { isEngineId } from './engine-id';
import { withLock } from './engine-lock';
import { engineDir, isInstalled, listInstalled, markerPath } from './engine-store';
import { BunmaskaError } from './errors';

const LINKS_DIR = '.links';
/** Younger staging dirs may belong to an install still extracting. */
const STALE_STAGING_MS = 60 * 60_000;

export const linkPath = (root: string, appPath: string): string =>
  join(root, LINKS_DIR, createHash('sha1').update(appPath).digest('hex'));

/** A refcount entry: which engine id an installed app needs. */
export type EngineLink = { readonly app: string; readonly engine: string };

/** Register an app as needing `engineId`; renamed into place, so a crash never tears it. */
export const linkApp = (root: string, appPath: string, engineId: string): void => {
  mkdirSync(join(root, LINKS_DIR), { recursive: true });
  const path = linkPath(root, appPath);
  const staging = `${path}.${process.pid}.tmp`;
  writeFileSync(staging, JSON.stringify({ app: appPath, engine: engineId }));
  renameSync(staging, path);
};

export const unlinkApp = (root: string, appPath: string): void => {
  rmSync(linkPath(root, appPath), { force: true });
};

/** Link files are named by the sha1 of the app path; anything else is a write in progress. */
const LINK_NAME = /^[0-9a-f]{40}$/;

const scanLinks = (root: string): { links: EngineLink[]; unreadable: string[] } => {
  const dir = join(root, LINKS_DIR);
  const links: EngineLink[] = [];
  const unreadable: string[] = [];
  for (const name of existsSync(dir) ? readdirSync(dir) : []) {
    if (!LINK_NAME.test(name)) {
      continue;
    }
    try {
      const raw = JSON.parse(readFileSync(join(dir, name), 'utf8')) as Partial<EngineLink>;
      if (typeof raw.app === 'string' && typeof raw.engine === 'string') {
        links.push({ app: raw.app, engine: raw.engine });
        continue;
      }
    } catch {
      // Counted below.
    }
    unreadable.push(join(dir, name));
  }
  return { links, unreadable };
};

/** Read every refcount entry. Malformed entries are skipped. */
export const readLinks = (root: string): EngineLink[] => scanLinks(root).links;

export type GcDeps = {
  /** Whether an app's install path still exists (default: real fs check). */
  readonly exists?: (appPath: string) => boolean;
  /** Report only; delete nothing. */
  readonly dryRun?: boolean;
  /** Recursive delete (default: `rmSync`). */
  readonly remove?: (path: string) => void;
};

export type GcResult = {
  readonly kept: string[];
  readonly removed: string[];
  readonly droppedLinks: number;
};

/**
 * Keep the engines a live app links; drop dead links, then remove every other engine
 * and interrupted-install leftovers. `dryRun` only reports.
 */
export const gc = async (root: string, deps: GcDeps = {}): Promise<GcResult> => {
  const exists = deps.exists ?? existsSync;
  const dryRun = deps.dryRun === true;
  const remove = deps.remove ?? ((path: string) => rmSync(path, { recursive: true, force: true }));
  const scan = (): GcResult => {
    const { links, unreadable } = scanLinks(root);
    if (unreadable.length > 0) {
      // Its engine may be in use: fail closed rather than free it.
      throw new BunmaskaError(
        `engine store: unreadable app link ${unreadable[0]}; delete it or relaunch that app, then prune again`,
        { code: 'ERR_ENGINE_LINK' },
      );
    }
    let droppedLinks = 0;
    const used = new Set<string>();
    for (const link of links) {
      if (exists(link.app)) {
        used.add(link.engine);
      } else {
        droppedLinks += 1;
        if (!dryRun) {
          unlinkApp(root, link.app);
        }
      }
    }
    const installed = listInstalled(root);
    const dirs = existsSync(root)
      ? readdirSync(root, { withFileTypes: true })
          .filter((entry) => entry.isDirectory())
          .map((entry) => entry.name)
      : [];
    const broken = dirs.filter((name) => isEngineId(name) && !isInstalled(root, name));
    const staleStaging = dirs.filter(
      (name) =>
        name.startsWith('.tmp-') &&
        Date.now() - statSync(join(root, name)).mtimeMs > STALE_STAGING_MS,
    );
    const removed = [...installed.filter((id) => !used.has(id)), ...broken].sort();
    const kept = installed.filter((id) => used.has(id)).sort();
    if (!dryRun) {
      for (const id of removed) {
        remove(markerPath(root, id)); // first, so a half-deleted engine never looks installed
        remove(engineDir(root, id));
      }
      for (const name of staleStaging) {
        remove(join(root, name));
      }
    }
    return { kept, removed, droppedLinks };
  };
  // A dry run mutates nothing, so it needs no lock; a real gc takes the store
  // lock so it can't delete an engine a concurrent install is renaming in.
  return dryRun ? scan() : withLock(root, async () => scan());
};
