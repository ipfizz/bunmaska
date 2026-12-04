/** The local modules entries import, transitively: what `bunmaska dev` restarts or rebuilds for. */

import { readFileSync, realpathSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/i;

/** A changing graph is walked again at most this often: a checkout touching 200 members walks once. */
const REWALK_MS = 120;

/**
 * Bare specifiers that name project files: tsconfig `paths` aliases and `#` subpath imports. Any
 * other bare name is a package, and resolving it could make Bun auto-install it.
 */
export const localAliases = (dir: string): ((specifier: string) => boolean) => {
  let keys: string[] = [];
  try {
    const tsconfig = Bun.JSONC.parse(readFileSync(join(dir, 'tsconfig.json'), 'utf8')) as {
      compilerOptions?: { paths?: Record<string, unknown> };
    } | null;
    keys = Object.keys(tsconfig?.compilerOptions?.paths ?? {});
  } catch {
    // No tsconfig, or a broken one Bun reports when the app runs.
  }
  return (specifier) =>
    specifier.startsWith('#') ||
    keys.some((key) =>
      key.endsWith('*') ? specifier.startsWith(key.slice(0, -1)) : specifier === key,
    );
};

/** Root-relative `/` paths of `entries` and every local module they import, transitively. */
const walk = (
  dir: string,
  entries: readonly string[],
  isAlias: (specifier: string) => boolean,
  ignored: (relPath: string) => boolean,
): Set<string> => {
  const found = new Set<string>();
  let root = resolve(dir);
  try {
    root = realpathSync(root);
  } catch {
    // A missing project still knows its entries.
  }
  const visit = (file: string): void => {
    const rel = relative(root, file).split(sep).join('/');
    if (found.has(rel) || rel.startsWith('..') || isAbsolute(rel) || ignored(rel)) {
      return;
    }
    found.add(rel);
    if (!SCRIPT_FILE.test(file)) {
      return;
    }
    let imports: readonly { readonly path: string }[];
    try {
      const loader = /x$/i.test(file) ? 'tsx' : 'ts';
      imports = new Bun.Transpiler({ loader }).scanImports(readFileSync(file, 'utf8'));
    } catch {
      return;
    }
    for (const { path } of imports) {
      if (/^\.{0,2}\//.test(path) || isAlias(path)) {
        try {
          visit(Bun.resolveSync(path, dirname(file)));
        } catch {
          // A missing local module is not a member yet.
        }
      }
    }
  };
  for (const entry of entries) {
    const path = resolve(dir, entry);
    try {
      visit(realpathSync(path));
    } catch {
      // Not on disk yet: still a member, so creating it restarts or rebuilds.
      visit(join(root, relative(resolve(dir), path)));
    }
  }
  return found;
};

export type ImportGraph = {
  /** Whether `relPath` is a member. A member's edit may add imports, so a later lookup re-walks. */
  readonly has: (relPath: string) => boolean;
};

/** The graph of `entries()`, walked on first use and again when the entries or a member change. */
export const importGraph = (
  dir: string,
  entries: () => readonly string[],
  isAlias: (specifier: string) => boolean,
  ignored: (relPath: string) => boolean,
): ImportGraph => {
  let walkedFor: string | undefined;
  let members = new Set<string>();
  let stale = false;
  let rewalkedAt = Number.NEGATIVE_INFINITY;
  return {
    has: (relPath) => {
      const current = entries();
      const key = current.join('\n');
      const now = Date.now();
      if (key !== walkedFor || (stale && now - rewalkedAt >= REWALK_MS)) {
        if (key === walkedFor) {
          rewalkedAt = now;
        }
        members = walk(dir, current, isAlias, ignored);
        walkedFor = key;
        stale = false;
      }
      const member = members.has(relPath);
      stale ||= member;
      return member;
    },
  };
};
