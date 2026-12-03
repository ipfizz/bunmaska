/** How `bunmaska dev` reacts to a changed path: restart, rebuild, reload or ignore. */

import { dirname, isAbsolute, posix, relative, resolve, sep } from 'node:path';
import { type BunmaskaConfig, CONFIG_FILE_NAMES, rendererOutDir } from '../common/config-schema';
import { readDevState } from '../main/dev-window-state';
import { isPreloadScript, isRuntimeAsset } from './app-assets';
import { importGraph, localAliases } from './dev-graph';
import { type IgnoreRule, isIgnoredPath, makeIgnore, pathParts } from './dev-watch';

export type ChangeAction = 'restart' | 'rebuild' | 'reload' | 'ignore';

/** The renderer build's inputs and output, relative to the project root. */
export type DevRenderer = {
  readonly entry: string;
  readonly outDir: string;
  readonly copy: readonly string[];
};

/** What the classifier watches for, every path relative to `dir`. */
export type DevProject = {
  readonly dir: string;
  /** The main-process entry. */
  readonly entry: string;
  readonly renderer?: DevRenderer;
  /** Preloads beyond the ones whose path names a preload: the config's and those windows used. */
  readonly preloads?: () => readonly string[];
  readonly ignored?: IgnoreRule;
  readonly log?: (message: string) => void;
};

export type DevProjectOptions = {
  readonly log: (message: string) => void;
  readonly warn?: (message: string) => void;
  /** The dev state file, where the app's windows record the preloads they bundled. */
  readonly statePath?: string;
};

const isOutside = (relPath: string): boolean =>
  relPath === '..' || relPath.startsWith('../') || isAbsolute(relPath);

/**
 * The config's dev inputs as the root-relative `/` paths watch events carry. They are watched
 * even inside an ignored folder (an outDir under `out/`); one outside the project cannot be.
 */
export const devProject = (
  dir: string,
  config: BunmaskaConfig,
  entry: string,
  { log, warn = log, statePath }: DevProjectOptions,
): DevProject & { readonly ignored: IgnoreRule } => {
  const toRel = (path: string): string => relative(dir, resolve(dir, path)).split(sep).join('/');
  const watched: string[] = [];
  const rel = (label: string, path: string, watchFolder = false): string => {
    const relPath = toRel(path);
    if (isOutside(relPath)) {
      warn(`${label} ${path} is outside the project, so edits to it are not watched`);
    } else {
      watched.push(watchFolder ? relPath : posix.dirname(relPath));
    }
    return relPath;
  };
  const renderer = config.renderer;
  const configured = (config.preload ?? []).map((path) => rel('preload', path));
  return {
    dir,
    entry: rel('entry', entry),
    ...(renderer === undefined
      ? {}
      : {
          renderer: {
            entry: rel('renderer.entry', renderer.entry),
            outDir: rel('renderer.outDir', rendererOutDir(renderer), true),
            copy: (renderer.copy ?? []).map((path) => rel('renderer.copy', path, true)),
          },
        }),
    preloads: () => [
      ...configured,
      ...(readDevState(statePath).preloads ?? []).map(toRel).filter((p) => !isOutside(p)),
    ],
    ignored: makeIgnore(watched),
    log,
  };
};

/** True when `parts` lies strictly under `root` (or is it, with `orSelf`). */
const isWithin = (parts: readonly string[], root: readonly string[], orSelf = false): boolean =>
  root.length > 0 &&
  root.length <= parts.length - (orSelf ? 0 : 1) &&
  root.every((part, i) => parts[i] === part);

/**
 * Restart for a module the entry or a preload imports, rebuild for the renderer's inputs, reload
 * for a web file. Everything else (a database, a log, TypeScript only another bundler reads, a
 * build's output) is ignored, so files an app or a tool writes never drive the loop.
 */
export const devClassifier = (project: DevProject): ((relPath: string) => ChangeAction) => {
  const { dir, renderer } = project;
  const ignored = project.ignored ?? isIgnoredPath;
  const isAlias = localAliases(dir);
  const graphOf = (entries: () => readonly string[]) => importGraph(dir, entries, isAlias, ignored);
  const main = graphOf(() => [project.entry]);
  const preloads = graphOf(project.preloads ?? (() => []));
  const rendererGraph = renderer === undefined ? undefined : graphOf(() => [renderer.entry]);
  const rendererRoot = renderer === undefined ? [] : pathParts(dirname(renderer.entry));
  const outDir = renderer === undefined ? [] : pathParts(renderer.outDir);
  const copies = (renderer?.copy ?? []).map(pathParts);
  return (relPath) => {
    const parts = pathParts(relPath);
    const path = parts.join('/');
    if (ignored(path)) {
      return 'ignore';
    }
    if (CONFIG_FILE_NAMES.includes(path)) {
      project.log?.(`${path} changed; restart bunmaska dev to apply it.`);
      return 'ignore';
    }
    // A window bundles its preload once, at construction: a reload would re-inject the stale one.
    if (preloads.has(path)) {
      return 'restart';
    }
    // The renderer build's own writes; an outDir may sit inside the renderer's folder.
    if (isWithin(parts, outDir)) {
      return isPreloadScript(path) ? 'restart' : 'reload';
    }
    if (main.has(path)) {
      return 'restart';
    }
    if (
      rendererGraph?.has(path) === true ||
      isWithin(parts, rendererRoot) ||
      copies.some((source) => isWithin(parts, source, true))
    ) {
      return 'rebuild';
    }
    if (isPreloadScript(path)) {
      return 'restart';
    }
    return isRuntimeAsset(path) ? 'reload' : 'ignore';
  };
};
