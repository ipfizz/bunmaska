// Windows has no system WebKit: the app loads a WinCairo engine from `webkit/` (--embed-engine)
// or the engine store (the baked `engine.id`).

import { cpSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BUNDLED_ENGINE_DIRNAME } from '../common/engine-store';
import { currentPlatform, type Platform } from '../common/platform';
import { BUNMASKA_VERSION } from '../common/version';
import {
  compileArgs,
  numericVersion,
  replaceBuildDir,
  stageAppPayload,
  targetOutDir,
} from './build-common';
import { runTool } from './run-tool';
import { buildZipArchive, type ZipEntry } from './zip';

export type WindowsLayout = {
  readonly appDir: string;
  readonly exeName: string;
  readonly exePath: string;
  /** The baked engine-id, read at launch (resolves the WinCairo engine to load). */
  readonly engineIdPath: string;
};

export const windowsLayout = (out: string, name: string): WindowsLayout => {
  const appDir = join(out, name);
  const exeName = `${name}.exe`;
  return {
    appDir,
    exeName,
    exePath: join(appDir, exeName),
    engineIdPath: join(appDir, 'engine.id'),
  };
};

export const zipFileName = (name: string): string => `${name}-windows-x64.zip`;

export type WindowsMetadata = {
  readonly title: string;
  readonly publisher: string;
  readonly version: string;
  readonly description: string;
  readonly hideConsole: boolean;
  /** A `.ico`; Bun does not convert other formats. */
  readonly icon?: string;
};

export const buildCompileArgs = (
  entry: string,
  outfile: string,
  meta: WindowsMetadata,
  host: Platform = currentPlatform(),
): string[] => {
  // Shrink the binary WITHOUT mangling identifiers: mangling would rename the user
  // app's functions/classes, breaking Function.name, instanceof-by-name, and stack
  // traces at runtime. Whitespace + syntax minification keeps the size win safely.
  const extra = ['--target=bun-windows-x64', '--minify-whitespace', '--minify-syntax'];
  if (meta.hideConsole) {
    extra.push('--windows-hide-console');
  }
  // Bun rejects every other --windows-* flag unless it runs on Windows (Bun 1.4.2).
  if (host === 'windows') {
    extra.push('--windows-title', meta.title);
    extra.push('--windows-publisher', meta.publisher);
    extra.push('--windows-version', meta.version);
    extra.push('--windows-description', meta.description);
    if (meta.icon !== undefined) {
      extra.push('--windows-icon', meta.icon);
    }
  }
  return compileArgs(entry, outfile, extra);
};

const compileWindowsBinary = async (
  entry: string,
  outfile: string,
  meta: WindowsMetadata,
): Promise<void> => {
  await runTool('bun build --compile', [
    process.execPath,
    ...buildCompileArgs(entry, outfile, meta),
  ]);
};

/** Forward-slash names under one `<topPrefix>/` folder, so extraction yields one directory. */
const collectZipEntries = (rootDir: string, topPrefix: string): ZipEntry[] => {
  const entries: ZipEntry[] = [];
  const walk = (dir: string, rel: string): void => {
    for (const item of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, item.name);
      const relPath = rel === '' ? item.name : `${rel}/${item.name}`;
      if (item.isDirectory()) {
        walk(abs, relPath);
      } else {
        entries.push({ name: `${topPrefix}/${relPath}`, content: readFileSync(abs) });
      }
    }
  };
  walk(rootDir, '');
  return entries;
};

export type BuildWindowsAppOptions = {
  /** A built renderer directory to ship as `renderer/` beside the executable. */
  readonly rendererDir?: string;
  /** `bunmaska.config` preloads to pre-bundle beyond the ones whose path names a preload. */
  readonly preloads?: readonly string[];
  readonly entry: string;
  readonly name: string;
  readonly out?: string;
  /** A `.ico` embedded into the `.exe` (Windows hosts only). */
  readonly icon?: string;
  /** Engine-id to bake (the per-app pin); `system` is a no-op on Windows (no OS WebKit). */
  readonly engineId?: string;
  /** Directory of a WinCairo WebKit engine to bundle into the app's `webkit/` folder. */
  readonly embedEngine?: string;
  /** The app's own version for the .exe; defaults to the framework version. */
  readonly version?: string;
  /** The update channel the app is built for (default `stable`); autoUpdater holds feeds to it. */
  readonly channel?: string;
};

export type BuildWindowsAppResult = {
  readonly appDir: string;
  readonly exePath: string;
  readonly zip: string;
};

export const buildWindowsApp = async (
  opts: BuildWindowsAppOptions,
): Promise<BuildWindowsAppResult> => {
  const out = targetOutDir(opts.out ?? process.cwd(), 'windows', 'x64');
  const layout = windowsLayout(out, opts.name);

  if (opts.icon !== undefined) {
    if (!existsSync(opts.icon)) {
      throw new Error(`bunmaska build: icon not found: ${opts.icon}`);
    }
    if (!opts.icon.toLowerCase().endsWith('.ico')) {
      throw new Error(`bunmaska build: --icon for Windows must be a .ico file (got ${opts.icon})`);
    }
  }

  // Validate before the slow compile so a bad path fails fast.
  if (opts.embedEngine !== undefined && !existsSync(join(opts.embedEngine, 'WebKit2.dll'))) {
    throw new Error(
      `bunmaska build: --embed-engine directory has no WebKit2.dll: ${opts.embedEngine}`,
    );
  }

  const engineId = opts.engineId ?? 'system';
  if (opts.embedEngine === undefined && engineId === 'system') {
    throw new Error(
      'bunmaska build: this Windows app would ship no web engine, so it could start on no PC. ' +
        'Embed one with --embed-engine <dir>, or engine.embed: true with an installed engine pin.',
    );
  }
  if (opts.embedEngine === undefined) {
    process.stderr.write(
      `bunmaska build: WARNING: ${engineId} is not embedded; the app starts only on PCs where it is installed in the engine store.\n`,
    );
  }

  // Start clean: cpSync merges, so files an earlier build shipped would ship again.
  replaceBuildDir(layout.appDir, layout.engineIdPath);

  if (currentPlatform() !== 'windows') {
    process.stderr.write(
      'bunmaska build: only a Windows host can embed the .exe icon and version info; building without them.\n',
    );
  }
  const meta: WindowsMetadata = {
    title: opts.name,
    publisher: opts.name,
    version: numericVersion(opts.version ?? BUNMASKA_VERSION),
    description: `${opts.name} built with Bunmaska`,
    hideConsole: true,
    ...(opts.icon !== undefined ? { icon: opts.icon } : {}),
  };
  await compileWindowsBinary(opts.entry, layout.exePath, meta);

  stageAppPayload(layout.appDir, { ...opts, version: opts.version ?? BUNMASKA_VERSION });

  writeFileSync(layout.engineIdPath, `${engineId}\n`);

  // The whole directory: WebKit2.dll needs its ICU/libcurl/ANGLE DLLs and helper processes.
  if (opts.embedEngine !== undefined) {
    cpSync(opts.embedEngine, join(layout.appDir, BUNDLED_ENGINE_DIRNAME), { recursive: true });
  }

  const zip = join(out, zipFileName(opts.name));
  await Bun.write(zip, buildZipArchive(collectZipEntries(layout.appDir, opts.name)));

  return { appDir: layout.appDir, exePath: layout.exePath, zip };
};
