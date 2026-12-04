/** The `fs.watch` side of `bunmaska dev`: which folders it watches, and what a watch error does. */

import { readdirSync, statSync, watch as fsWatch } from 'node:fs';
import { resolve } from 'node:path';
import { currentPlatform, type Platform } from '../common/platform';
import { type IgnoreRule, isIgnoredPath, makeWatchHandler } from './dev-watch';

/** The slice of an `fs.watch` watcher the tree uses. */
export type Watcher = {
  readonly on: (event: 'error', listener: (error: Error) => void) => unknown;
  readonly close: () => void;
};

export type WatchFn = (
  path: string,
  options: { readonly recursive: boolean },
  listener: (event: string, name: string | null) => void,
) => Watcher;

const nodeWatch: WatchFn = (path, options, listener) =>
  fsWatch(path, options, (event, name) => {
    listener(event, name === null ? null : String(name));
  });

export type WatchTreeOptions = {
  readonly ignored?: IgnoreRule;
  /** The first watch error; the tree watches again once. */
  readonly warn: (message: string) => void;
  /** A second error, or a failed re-watch: live reload has stopped. */
  readonly onFatal: (message: string) => void;
  readonly platform?: Platform;
  readonly watch?: WatchFn;
};

const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/**
 * The folders to watch, as root-relative paths: the root, recursively. On Linux each inotify
 * watch covers one folder, so ignored trees (node_modules, .git) would use up the user's watch
 * limit: there the root is watched alone, and each top-level folder not ignored recursively.
 */
export const watchRoots = (
  dir: string,
  ignored: IgnoreRule,
  platform: Platform,
): { readonly rel: string; readonly recursive: boolean }[] =>
  platform !== 'linux'
    ? [{ rel: '', recursive: true }]
    : [
        { rel: '', recursive: false },
        ...readdirSync(dir, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !ignored(entry.name, true))
          .map((entry) => ({ rel: entry.name, recursive: true })),
      ];

/** Watch `dir` for real edits (see makeWatchHandler); a failing watch re-arms once, then is fatal. */
export const watchTree = (
  dir: string,
  onChange: (relPath: string) => void,
  options: WatchTreeOptions,
): { readonly close: () => void } => {
  const ignored = options.ignored ?? isIgnoredPath;
  const platform = options.platform ?? currentPlatform();
  const watch = options.watch ?? nodeWatch;
  const handle = makeWatchHandler(dir, onChange, ignored);
  const watchers = new Map<string, Watcher>();
  let rearmed = false;
  let closed = false;
  const closeAll = (): void => {
    for (const watcher of watchers.values()) {
      watcher.close();
    }
    watchers.clear();
  };
  const add = (rel: string, recursive: boolean): void => {
    const watcher = watch(resolve(dir, rel), { recursive }, (_event, name) => {
      if (name === null) {
        return;
      }
      const relPath = rel === '' ? name : `${rel}/${name}`;
      handle(relPath);
      // A top-level folder created later gets its own recursive watch.
      if (!recursive && !watchers.has(relPath) && isFolder(resolve(dir, relPath))) {
        if (!ignored(relPath, true)) {
          add(relPath, true);
        }
      }
    });
    watcher.on('error', (error) => {
      // A deleted top-level folder takes its watch with it; that is not a failure.
      if (rel !== '' && !isFolder(resolve(dir, rel))) {
        watcher.close();
        watchers.delete(rel);
        return;
      }
      fail(error);
    });
    watchers.set(rel, watcher);
  };
  const arm = (): void => {
    for (const root of watchRoots(dir, ignored, platform)) {
      add(root.rel, root.recursive);
    }
  };
  // Unhandled, a watch error (inotify ENOSPC) kills the supervisor and orphans the app.
  const fail = (error: Error): void => {
    if (closed) {
      return;
    }
    closeAll();
    let cause = error;
    if (!rearmed) {
      rearmed = true;
      options.warn(`file watching failed (${error.message}); watching again`);
      try {
        arm();
        return;
      } catch (retry) {
        closeAll();
        cause = retry instanceof Error ? retry : new Error(String(retry));
      }
    }
    closed = true;
    options.onFatal(`file watching stopped (${cause.message})`);
  };
  arm();
  return {
    close: () => {
      closed = true;
      closeAll();
    },
  };
};
