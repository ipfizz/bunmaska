// A classic IIFE: an app's index.html includes the bundle with a plain `<script src>`.

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import type { BunmaskaRendererConfig } from '../common/config-schema';
import { rendererOutDir } from '../common/config-schema';
import { InvalidArgumentError } from '../common/errors';

export type RendererBuildResult = {
  readonly outDir: string;
  /** Names written into `outDir`: the bundle's files first, then the copies. */
  readonly written: readonly string[];
  /** Every file written, as `/` paths relative to `outDir`. */
  readonly files: readonly string[];
};

export type RendererMode = 'development' | 'production';

/** Bundles `entry` into `outDir`; resolves to the files written, relative to `outDir`. */
export type RendererBundler = (
  entry: string,
  outDir: string,
  mode: RendererMode,
) => Promise<readonly string[]>;

const toSlash = (path: string): string => path.split(sep).join('/');

const defaultBundler: RendererBundler = async (entry, outDir, mode) => {
  const result = await Bun.build({
    entrypoints: [entry],
    outdir: outDir,
    target: 'browser',
    format: 'iife',
    // The define picks the JSX runtime too: development emits jsxDEV, production jsx.
    define: { 'process.env.NODE_ENV': JSON.stringify(mode) },
    naming: '[dir]/[name].[ext]',
    throw: false,
  });
  if (!result.success) {
    const messages = result.logs.map((log) => log.message).join('\n');
    throw new InvalidArgumentError(`renderer build failed for ${entry}:\n${messages}`);
  }
  return result.outputs.map((artifact) => toSlash(relative(outDir, artifact.path)));
};

/** The files a copy of `from` lands as, relative to the output folder. */
const copiedFiles = (from: string, name: string): string[] =>
  statSync(from).isDirectory()
    ? readdirSync(from, { recursive: true, withFileTypes: true })
        .filter((item) => !item.isDirectory())
        .map((item) => toSlash(join(name, relative(from, join(item.parentPath, item.name)))))
    : [name];

export type RendererBuildOptions = {
  readonly bundler?: RendererBundler;
  /** Where to write instead of the configured outDir. */
  readonly outDir?: string;
};

/** Bundle the entry, then copy `copy` in verbatim; paths resolve against `projectDir`. */
export const buildRenderer = async (
  projectDir: string,
  renderer: BunmaskaRendererConfig,
  mode: RendererMode = 'production',
  options: RendererBuildOptions = {},
): Promise<RendererBuildResult> => {
  const entry = resolve(projectDir, renderer.entry);
  if (!existsSync(entry)) {
    throw new InvalidArgumentError(`renderer.entry not found: ${entry}`);
  }
  const outDir = options.outDir ?? resolve(projectDir, rendererOutDir(renderer));
  mkdirSync(outDir, { recursive: true });
  const files = [...(await (options.bundler ?? defaultBundler)(entry, outDir, mode))];
  const written = files.map((file) => basename(file));
  for (const relPath of renderer.copy ?? []) {
    const from = resolve(projectDir, relPath);
    if (!existsSync(from)) {
      throw new InvalidArgumentError(`renderer.copy source not found: ${from}`);
    }
    const name = basename(from);
    cpSync(from, join(outDir, name), { recursive: true });
    written.push(name);
    files.push(...copiedFiles(from, name));
  }
  return { outDir, written, files };
};

/**
 * `bunmaska dev`'s rebuild into the configured outDir. It removes what the previous rebuild wrote
 * and this one did not (an asset's old hashed name, a deleted copy), never anything else there.
 */
export const devRendererBuild = (
  projectDir: string,
  renderer: BunmaskaRendererConfig,
): (() => Promise<RendererBuildResult>) => {
  let previous: ReadonlySet<string> = new Set();
  return async () => {
    const result = await buildRenderer(projectDir, renderer, 'development');
    const current = new Set(result.files);
    for (const file of previous) {
      if (!current.has(file)) {
        rmSync(join(result.outDir, file), { force: true });
      }
    }
    previous = current;
    return result;
  };
};
